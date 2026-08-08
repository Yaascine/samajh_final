"""Real-model gate: image -> qwen3-vl:8b -> schema-valid JSON, or an honest failure.

Run this before trusting any downstream classification::

    ./.venv/bin/python scripts/poc_ollama.py
    ./.venv/bin/python scripts/poc_ollama.py --image ~/Desktop/ticket.jpeg

The script reports which transport carried the JSON (``content`` or
``thinking``) because that distinction is the whole reason this adapter exists.
Exit code is non-zero when extraction fails, so it is usable as a smoke test.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "apps" / "api"))

from samajh_api.ai.base import QuestionContext  # noqa: E402
from samajh_api.ai.ollama_provider import (  # noqa: E402
    OllamaAIProvider,
    ProviderError,
)
from samajh_api.core.config import get_settings  # noqa: E402

# The known-good case from manual testing: a student who added numerators and
# denominators independently.
DEFAULT_QUESTION = QuestionContext(
    question_id="q1",
    printed_question="1/2 + 1/4 = ?",
    region_type="working",
    expects_working=True,
)

CANDIDATE_IMAGES = [
    Path.home() / "Desktop" / "samajh-playground" / "test-ticket.jpeg",
    REPO_ROOT / "data" / "demo" / "synthetic-q1-crop.png",
]


def resolve_image(explicit: str | None) -> Path:
    """Pick the image to send, preferring an explicitly supplied path."""
    if explicit:
        path = Path(explicit).expanduser()
        if not path.is_file():
            raise SystemExit(f"Image not found: {path}")
        return path

    for candidate in CANDIDATE_IMAGES:
        if candidate.is_file():
            return candidate

    raise SystemExit(
        "No test image available. Generate one with:\n"
        "  ./.venv/bin/python scripts/make_test_crop.py\n"
        "or pass a photograph with --image PATH."
    )


async def run(image: Path, question: QuestionContext, debug: bool) -> int:
    settings = get_settings()
    provider = OllamaAIProvider(
        base_url=settings.ollama_base_url,
        model=settings.ollama_model,
        timeout_seconds=settings.ollama_timeout_seconds,
        keep_alive=settings.ollama_keep_alive,
        max_concurrency=settings.samajh_ai_max_concurrency,
        debug=debug,
    )

    health = await provider.health_check()
    print(f"health: {health.message}")
    if not health.available:
        print("Ollama is unavailable. Start it with: ollama serve")
        return 2

    print(f"image:  {image}")
    print(f"model:  {provider.model}")
    print(f"prompt: {question.printed_question}")
    print("-" * 60)

    started = time.perf_counter()
    try:
        result = await provider.extract_student_work(str(image), question)
    except ProviderError as exc:
        elapsed = int((time.perf_counter() - started) * 1000)
        print(f"FAILED after {elapsed} ms: {exc}")
        print("Downstream this becomes NEEDS_TEACHER_REVIEW, never a guess.")
        return 1

    elapsed = int((time.perf_counter() - started) * 1000)
    print(json.dumps(result.model_dump(mode="json"), indent=2, ensure_ascii=False))
    print("-" * 60)
    print(f"latency: {elapsed} ms")
    print(f"usable transcription: {result.has_usable_transcription()}")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", help="Path to a ticket photo or evidence crop.")
    parser.add_argument(
        "--question",
        default=DEFAULT_QUESTION.printed_question,
        help="Printed question text shown to the model as context.",
    )
    parser.add_argument("--debug", action="store_true", help="Log response shapes.")
    args = parser.parse_args()

    if args.debug:
        logging.basicConfig(level=logging.DEBUG, format="%(name)s: %(message)s")

    question = DEFAULT_QUESTION.model_copy(update={"printed_question": args.question})
    raise SystemExit(asyncio.run(run(resolve_image(args.image), question, args.debug)))


if __name__ == "__main__":
    main()
