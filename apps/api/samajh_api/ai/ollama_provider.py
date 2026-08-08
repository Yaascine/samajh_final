"""Adapter for a locally running Ollama server.

Design notes that matter for this specific deployment:

* One crop per request. Sending a whole ticket -- let alone a batch photo --
  to an 8B model on a 16 GB laptop degrades transcription badly and blows the
  latency budget. Cropping first is what makes the accuracy targets reachable.
* ``think: false`` is requested but *not trusted*. On Ollama 0.32.5 the
  installed ``qwen3-vl:8b`` build was observed returning an empty
  ``message.content`` with the answer sitting in ``message.thinking``. The
  parser treats both fields as possible transports.
* A failure never becomes a guess. Every unrecoverable path raises
  ``ProviderExtractionError`` so the pipeline can mark the result
  ``NEEDS_TEACHER_REVIEW`` instead of inventing a transcription.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import time
from pathlib import Path
from typing import Any

import httpx

from samajh_api.ai.base import (
    ClassificationResult,
    LessonContext,
    QuestionContext,
    RemedialLesson,
)
from samajh_api.ai.json_extract import parse_ollama_message
from samajh_api.ai.prompts import (
    EXTRACTION_SYSTEM_PROMPT,
    LESSON_SYSTEM_PROMPT,
    REPAIR_PROMPT,
    build_extraction_prompt,
    build_lesson_prompt,
)
from samajh_api.ai.schemas import (
    EXTRACTION_JSON_SCHEMA,
    AIHealth,
    ExtractionResult,
)

logger = logging.getLogger(__name__)

LESSON_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "language": {"type": "string", "enum": ["en", "ur"]},
        "topic": {"type": "string"},
        "main_misconception": {"type": "string"},
        "learning_objective_urdu": {"type": "string"},
        "teacher_explanation_urdu": {"type": "string"},
        "board_example": {"type": "string"},
        "analogy_urdu": {"type": "string"},
        "questions_to_ask_urdu": {"type": "array", "items": {"type": "string"}},
        "final_check_question": {"type": "string"},
        "expected_answer": {"type": "string"},
        "sections": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title_urdu": {"type": "string"},
                    "duration_seconds": {"type": "integer"},
                    "instructions_urdu": {"type": "string"},
                },
                "required": ["title_urdu", "duration_seconds", "instructions_urdu"],
            },
        },
    },
    "required": [
        "language",
        "topic",
        "main_misconception",
        "learning_objective_urdu",
        "teacher_explanation_urdu",
        "board_example",
        "analogy_urdu",
        "questions_to_ask_urdu",
        "final_check_question",
        "expected_answer",
        "sections",
    ],
}


class ProviderError(RuntimeError):
    """The provider could not be reached or behaved unexpectedly."""

    code = "provider_error"

    def __init__(self, safe_message: str):
        super().__init__(safe_message)
        self.safe_message = safe_message


class ProviderUnavailableError(ProviderError):
    code = "ollama_unavailable"


class ProviderTimeoutError(ProviderError):
    code = "ollama_timeout"


class ProviderModelMissingError(ProviderError):
    code = "model_missing"


class ProviderExtractionError(ProviderError):
    """A response arrived but never yielded schema-valid JSON.

    Callers must translate this into ``NEEDS_TEACHER_REVIEW``. It is never a
    licence to fabricate a transcription.
    """

    code = "malformed_json"


class OllamaAIProvider:
    """``AIProvider`` backed by a local Ollama ``/api/chat`` endpoint."""

    name = "ollama"
    real_ai = True

    def __init__(
        self,
        base_url: str = "http://localhost:11434",
        model: str = "qwen3-vl:8b",
        timeout_seconds: int = 120,
        keep_alive: str = "10m",
        max_concurrency: int = 1,
        debug: bool = False,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout_seconds = timeout_seconds
        self.keep_alive = keep_alive
        self.debug = debug
        # Guards the laptop, not the server: concurrent 8B vision requests on
        # 16 GB unified memory swap rather than parallelise.
        self._semaphore = asyncio.Semaphore(max(1, max_concurrency))
        self._last_latency_ms: int | None = None
        self._last_error: str | None = None

    # -- transport -------------------------------------------------------

    async def _chat(
        self,
        messages: list[dict[str, Any]],
        schema: dict[str, Any],
    ) -> dict[str, Any]:
        """POST one chat completion and return the raw decoded response."""
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": False,
            # Requested, but the parser does not depend on it being honoured.
            "think": False,
            "format": schema,
            "keep_alive": self.keep_alive,
            "options": {
                # Transcription is not a creative task. Near-greedy decoding
                # makes repeated runs over the same crop reproducible.
                "temperature": 0.0,
                "top_p": 0.9,
            },
        }

        started = time.perf_counter()
        async with self._semaphore:
            try:
                async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                    response = await client.post(
                        f"{self.base_url}/api/chat", json=payload
                    )
                    response.raise_for_status()
                    data = response.json()
            except httpx.TimeoutException as exc:
                self._last_error = f"timeout after {self.timeout_seconds}s"
                raise ProviderTimeoutError(
                    f"Ollama timed out after {self.timeout_seconds} seconds."
                ) from exc
            except httpx.HTTPStatusError as exc:
                self._last_error = f"HTTP {exc.response.status_code}"
                if exc.response.status_code == 404:
                    raise ProviderModelMissingError(
                        f"The configured Ollama model {self.model} is not installed."
                    ) from exc
                raise ProviderError("Ollama returned an unexpected response.") from exc
            except httpx.HTTPError as exc:
                self._last_error = "connection failed"
                raise ProviderUnavailableError("Could not reach Ollama.") from exc
            finally:
                self._last_latency_ms = int((time.perf_counter() - started) * 1000)

        self._last_error = None
        return data

    @staticmethod
    def _encode_image(image_path: str) -> str:
        path = Path(image_path)
        if not path.is_file():
            raise ProviderError(f"Evidence image not found: {path.name}")
        try:
            return base64.b64encode(path.read_bytes()).decode("ascii")
        except OSError as exc:
            raise ProviderError("The evidence image could not be read.") from exc

    def _log_shape(self, stage: str, message: dict[str, Any] | None) -> None:
        """Log where JSON was found -- never the reasoning text itself."""
        if not self.debug or not message:
            return
        content = message.get("content") or ""
        thinking = message.get("thinking") or ""
        logger.debug(
            "ollama %s: content_len=%d thinking_len=%d",
            stage,
            len(content) if isinstance(content, str) else 0,
            len(thinking) if isinstance(thinking, str) else 0,
        )

    # -- AIProvider ------------------------------------------------------

    async def extract_student_work(
        self,
        image_path: str,
        question_context: QuestionContext,
    ) -> ExtractionResult:
        """Transcribe one evidence crop, retrying once with a repair prompt."""
        encoded = self._encode_image(image_path)
        instruction = build_extraction_prompt(question_context)

        messages: list[dict[str, Any]] = [
            {"role": "system", "content": EXTRACTION_SYSTEM_PROMPT},
            {"role": "user", "content": instruction, "images": [encoded]},
        ]

        data = await self._chat(messages, EXTRACTION_JSON_SCHEMA)
        message = data.get("message") if isinstance(data, dict) else None
        self._log_shape("extract", message)
        result, source = parse_ollama_message(message, ExtractionResult)

        if result is not None:
            result._response_source = source
            if self.debug:
                logger.debug("ollama extract: parsed from %s", source)
            return result

        # One repair attempt. The image is resent so the model is not asked to
        # recall what it saw -- only to restate it in the required shape.
        repair_messages = messages + [
            {
                "role": "assistant",
                "content": _safe_assistant_echo(message),
            },
            {"role": "user", "content": REPAIR_PROMPT, "images": [encoded]},
        ]
        data = await self._chat(repair_messages, EXTRACTION_JSON_SCHEMA)
        message = data.get("message") if isinstance(data, dict) else None
        self._log_shape("extract-repair", message)
        result, source = parse_ollama_message(message, ExtractionResult)

        if result is not None:
            result._used_repair_retry = True
            result._response_source = source
            if self.debug:
                logger.debug("ollama extract: parsed from %s after repair", source)
            return result

        raise ProviderExtractionError(
            "Model output was malformed after one repair attempt."
        )

    async def classify_difficult_case(
        self,
        extraction: ExtractionResult,
        question_context: QuestionContext,
    ) -> ClassificationResult:
        """Not used in the MVP: classification stays deterministic.

        Kept to satisfy the provider protocol. Routing ambiguous cases to the
        same model that produced the ambiguity would launder uncertainty into
        false confidence, so Samajh sends them to the teacher instead.
        """
        return ClassificationResult(
            category="NEEDS_TEACHER_REVIEW",
            confidence=0.0,
            explanation=(
                "Ambiguous cases are routed to the teacher rather than to a "
                "second model opinion."
            ),
            abstained=True,
        )

    async def generate_remedial_lesson(
        self,
        lesson_context: LessonContext,
    ) -> RemedialLesson:
        """Generate a validated five-minute plan in the requested language."""
        messages = [
            {"role": "system", "content": LESSON_SYSTEM_PROMPT},
            {"role": "user", "content": build_lesson_prompt(lesson_context)},
        ]

        data = await self._chat(messages, LESSON_JSON_SCHEMA)
        message = data.get("message") if isinstance(data, dict) else None
        self._log_shape("lesson", message)
        lesson, _ = parse_ollama_message(message, RemedialLesson)

        if lesson is None:
            repair_messages = messages + [
                {"role": "assistant", "content": _safe_assistant_echo(message)},
                {"role": "user", "content": REPAIR_PROMPT},
            ]
            data = await self._chat(repair_messages, LESSON_JSON_SCHEMA)
            message = data.get("message") if isinstance(data, dict) else None
            self._log_shape("lesson-repair", message)
            lesson, _ = parse_ollama_message(message, RemedialLesson)

        if lesson is None:
            raise ProviderExtractionError(
                "Lesson output did not match the required schema."
            )
        return lesson

    async def health_check(self) -> AIHealth:
        """Probe reachability and confirm the configured model is installed."""
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                response = await client.get(f"{self.base_url}/api/tags")
                response.raise_for_status()
                tags = response.json()
        except httpx.HTTPError as exc:
            return AIHealth(
                provider=self.name,
                available=False,
                model=self.model,
                real_ai=True,
                message="Ollama is not running or the model is unavailable.",
                last_latency_ms=self._last_latency_ms,
                last_error=str(exc.__class__.__name__),
            )

        models = tags.get("models", []) if isinstance(tags, dict) else []
        installed = {m.get("name") for m in models if isinstance(m, dict)}

        if self.model not in installed:
            return AIHealth(
                provider=self.name,
                available=False,
                model=self.model,
                real_ai=True,
                message=f"Ollama is running but {self.model} is not installed.",
                last_latency_ms=self._last_latency_ms,
                last_error="model_not_installed",
            )

        entry = next(
            (m for m in models if isinstance(m, dict) and m.get("name") == self.model),
            {},
        )
        capabilities = entry.get("capabilities") or []
        if capabilities and "vision" not in capabilities:
            return AIHealth(
                provider=self.name,
                available=False,
                model=self.model,
                real_ai=True,
                message=f"{self.model} does not accept image input.",
                last_latency_ms=self._last_latency_ms,
                last_error="no_vision_capability",
            )

        return AIHealth(
            provider=self.name,
            available=True,
            model=self.model,
            real_ai=True,
            message="Local vision model is available.",
            last_latency_ms=self._last_latency_ms,
            last_error=self._last_error,
        )


def _safe_assistant_echo(message: dict[str, Any] | None) -> str:
    """Summarise a failed turn for the repair prompt without echoing reasoning.

    Feeding the raw thinking trace back would both waste context and risk
    re-surfacing it later. The model only needs to know its last reply was
    rejected.
    """
    if not message:
        return "(no reply)"
    content = message.get("content")
    if isinstance(content, str) and content.strip():
        return content.strip()[:400]
    return "(reply was not valid JSON)"
