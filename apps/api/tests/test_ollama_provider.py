"""Transport-level tests for ``OllamaAIProvider`` against a mocked Ollama.

These cover the behaviours that only show up at the HTTP boundary: the single
repair retry, refusal to fabricate after that retry fails, timeout handling,
and health probing. No real model is contacted.
"""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
import respx

from samajh_api.ai.base import LessonContext, QuestionContext
from samajh_api.ai.ollama_provider import (
    OllamaAIProvider,
    ProviderError,
    ProviderExtractionError,
)
from samajh_api.ai.schemas import Readability

BASE_URL = "http://localhost:11434"
CHAT_URL = f"{BASE_URL}/api/chat"
TAGS_URL = f"{BASE_URL}/api/tags"

VALID_EXTRACTION = {
    "visible_work": "1/2 + 1/4 = 2/6",
    "final_answer": "2/6",
    "normalized_steps": [],
    "readability": "clear",
    "uncertain_characters": [],
    "provider_confidence": 0.95,
}

QUESTION = QuestionContext(
    question_id="q1",
    printed_question="1/2 + 1/4 = ?",
    region_type="working",
    expects_working=True,
)


@pytest.fixture
def crop(tmp_path: Path) -> Path:
    """A tiny on-disk file standing in for an evidence crop."""
    path = tmp_path / "crop.png"
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)
    return path


def chat_reply(content: str = "", thinking: str = "") -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "model": "qwen3-vl:8b",
            "message": {"role": "assistant", "content": content, "thinking": thinking},
            "done": True,
        },
    )


def provider(**kwargs) -> OllamaAIProvider:
    return OllamaAIProvider(base_url=BASE_URL, model="qwen3-vl:8b", **kwargs)


@respx.mock
@pytest.mark.asyncio
async def test_extracts_from_content(crop: Path):
    respx.post(CHAT_URL).mock(
        return_value=chat_reply(content=json.dumps(VALID_EXTRACTION))
    )
    result = await provider().extract_student_work(str(crop), QUESTION)
    assert result.final_answer == "2/6"
    assert result.readability is Readability.CLEAR
    assert result._response_source == "content"
    assert result._used_repair_retry is False


@respx.mock
@pytest.mark.asyncio
async def test_extracts_from_thinking_without_retrying(crop: Path):
    """The observed qwen3-vl shape must succeed on the first request."""
    route = respx.post(CHAT_URL).mock(
        return_value=chat_reply(content="", thinking=json.dumps(VALID_EXTRACTION))
    )
    result = await provider().extract_student_work(str(crop), QUESTION)
    assert result.final_answer == "2/6"
    assert result._response_source == "thinking"
    assert result._used_repair_retry is False
    assert route.call_count == 1, "thinking fallback should not cost a repair call"


@respx.mock
@pytest.mark.asyncio
async def test_malformed_reply_triggers_exactly_one_repair(crop: Path):
    route = respx.post(CHAT_URL).mock(
        side_effect=[
            chat_reply(content="I think the answer is two sixths."),
            chat_reply(content=json.dumps(VALID_EXTRACTION)),
        ]
    )
    result = await provider().extract_student_work(str(crop), QUESTION)
    assert result.final_answer == "2/6"
    assert result._used_repair_retry is True
    assert route.call_count == 2


@respx.mock
@pytest.mark.asyncio
async def test_repair_resends_the_image(crop: Path):
    """The repair turn must not ask the model to recall the crop from memory."""
    route = respx.post(CHAT_URL).mock(
        side_effect=[
            chat_reply(content="no json here"),
            chat_reply(content=json.dumps(VALID_EXTRACTION)),
        ]
    )
    await provider().extract_student_work(str(crop), QUESTION)

    repair_body = json.loads(route.calls[1].request.content)
    assert any("images" in message for message in repair_body["messages"])


@respx.mock
@pytest.mark.asyncio
async def test_two_malformed_replies_raise_rather_than_guess(crop: Path):
    route = respx.post(CHAT_URL).mock(return_value=chat_reply(content="still prose"))
    with pytest.raises(ProviderExtractionError):
        await provider().extract_student_work(str(crop), QUESTION)
    assert route.call_count == 2, "exactly one repair attempt, then abstain"


@respx.mock
@pytest.mark.asyncio
async def test_thinking_text_never_leaks_into_repair_prompt(crop: Path):
    """Reasoning traces must not be echoed back or stored."""
    secret = "internal deliberation that must not be echoed"
    route = respx.post(CHAT_URL).mock(
        side_effect=[
            chat_reply(content="", thinking=secret),
            chat_reply(content=json.dumps(VALID_EXTRACTION)),
        ]
    )
    await provider().extract_student_work(str(crop), QUESTION)
    assert secret not in route.calls[1].request.content.decode()


@respx.mock
@pytest.mark.asyncio
async def test_request_payload_matches_the_documented_contract(crop: Path):
    route = respx.post(CHAT_URL).mock(
        return_value=chat_reply(content=json.dumps(VALID_EXTRACTION))
    )
    await provider(keep_alive="10m").extract_student_work(str(crop), QUESTION)

    body = json.loads(route.calls[0].request.content)
    assert body["model"] == "qwen3-vl:8b"
    assert body["stream"] is False
    assert body["think"] is False
    assert body["keep_alive"] == "10m"
    assert body["options"]["temperature"] == 0.0
    assert body["format"]["properties"]["readability"]["enum"] == [
        "clear",
        "partial",
        "unreadable",
    ]
    assert len(body["messages"][1]["images"]) == 1


@respx.mock
@pytest.mark.asyncio
async def test_prompt_forbids_solving_the_question(crop: Path):
    route = respx.post(CHAT_URL).mock(
        return_value=chat_reply(content=json.dumps(VALID_EXTRACTION))
    )
    await provider().extract_student_work(str(crop), QUESTION)

    body = json.loads(route.calls[0].request.content)
    instruction = body["messages"][1]["content"]
    assert "Do not solve the question" in instruction
    assert "Do not correct the student" in instruction
    assert "1/2 + 1/4 = ?" in instruction


@respx.mock
@pytest.mark.asyncio
async def test_timeout_raises_provider_error(crop: Path):
    respx.post(CHAT_URL).mock(side_effect=httpx.ReadTimeout("too slow"))
    with pytest.raises(ProviderError):
        await provider(timeout_seconds=1).extract_student_work(str(crop), QUESTION)


@respx.mock
@pytest.mark.asyncio
async def test_server_error_raises_provider_error(crop: Path):
    respx.post(CHAT_URL).mock(return_value=httpx.Response(500, text="boom"))
    with pytest.raises(ProviderError):
        await provider().extract_student_work(str(crop), QUESTION)


@pytest.mark.asyncio
async def test_missing_image_raises_before_any_request(tmp_path: Path):
    with pytest.raises(ProviderError):
        await provider().extract_student_work(str(tmp_path / "absent.png"), QUESTION)


@respx.mock
@pytest.mark.asyncio
async def test_error_message_does_not_leak_filesystem_path(tmp_path: Path):
    missing = tmp_path / "secret-dir" / "absent.png"
    with pytest.raises(ProviderError) as exc:
        await provider().extract_student_work(str(missing), QUESTION)
    assert "secret-dir" not in str(exc.value)


# --- health -------------------------------------------------------------


@respx.mock
@pytest.mark.asyncio
async def test_health_reports_available_when_model_present():
    respx.get(TAGS_URL).mock(
        return_value=httpx.Response(
            200,
            json={
                "models": [
                    {"name": "qwen3-vl:8b", "capabilities": ["vision", "completion"]}
                ]
            },
        )
    )
    health = await provider().health_check()
    assert health.available is True
    assert health.real_ai is True
    assert health.message == "Local vision model is available."


@respx.mock
@pytest.mark.asyncio
async def test_health_reports_unavailable_when_ollama_is_down():
    respx.get(TAGS_URL).mock(side_effect=httpx.ConnectError("refused"))
    health = await provider().health_check()
    assert health.available is False
    assert health.real_ai is True, "must not silently masquerade as mock data"
    assert "not running" in health.message


@respx.mock
@pytest.mark.asyncio
async def test_health_detects_missing_model():
    respx.get(TAGS_URL).mock(
        return_value=httpx.Response(200, json={"models": [{"name": "llama3:8b"}]})
    )
    health = await provider().health_check()
    assert health.available is False
    assert "not installed" in health.message


@respx.mock
@pytest.mark.asyncio
async def test_health_detects_model_without_vision():
    respx.get(TAGS_URL).mock(
        return_value=httpx.Response(
            200,
            json={"models": [{"name": "qwen3-vl:8b", "capabilities": ["completion"]}]},
        )
    )
    health = await provider().health_check()
    assert health.available is False
    assert "image input" in health.message


# --- lesson generation --------------------------------------------------

VALID_LESSON = {
    "language": "ur",
    "topic": "Adding fractions with unlike denominators",
    "main_misconception": "ADDED_NUMERATORS_AND_DENOMINATORS",
    "learning_objective_urdu": "طلبہ مساوی حصے بنانا سیکھیں گے۔",
    "teacher_explanation_urdu": "مخرج حصے کی جسامت بتاتا ہے۔",
    "board_example": "1/2 + 1/4 = 2/4 + 1/4 = 3/4",
    "analogy_urdu": "روٹی کے ٹکڑے برابر کریں۔",
    "questions_to_ask_urdu": ["کیا حصے برابر ہیں؟", "مخرج کیا بتاتا ہے؟"],
    "final_check_question": "1/3 + 1/6 = ?",
    "expected_answer": "1/2",
    "sections": [
        {
            "title_urdu": "تعارف",
            "duration_seconds": 60,
            "instructions_urdu": "سوال بورڈ پر لکھیں۔",
        },
        {
            "title_urdu": "مشق",
            "duration_seconds": 240,
            "instructions_urdu": "مثال حل کریں۔",
        },
    ],
}

LESSON_CONTEXT = LessonContext(
    topic="Adding fractions with unlike denominators",
    main_misconception="ADDED_NUMERATORS_AND_DENOMINATORS",
    main_misconception_label_en="Added numerators and denominators",
    main_misconception_share=0.4,
    total_students=30,
)


@respx.mock
@pytest.mark.asyncio
async def test_lesson_parses_from_thinking_and_totals_five_minutes():
    respx.post(CHAT_URL).mock(
        return_value=chat_reply(content="", thinking=json.dumps(VALID_LESSON))
    )
    lesson = await provider().generate_remedial_lesson(LESSON_CONTEXT)
    assert lesson.total_duration_seconds == 300
    assert lesson.is_fallback is False
    assert len(lesson.questions_to_ask_urdu) == 2


@respx.mock
@pytest.mark.asyncio
async def test_lesson_sends_no_image():
    route = respx.post(CHAT_URL).mock(
        return_value=chat_reply(content=json.dumps(VALID_LESSON))
    )
    await provider().generate_remedial_lesson(LESSON_CONTEXT)
    body = json.loads(route.calls[0].request.content)
    assert all("images" not in message for message in body["messages"])


@respx.mock
@pytest.mark.asyncio
async def test_unparseable_lesson_raises_for_fallback_handling():
    respx.post(CHAT_URL).mock(return_value=chat_reply(content="no json"))
    with pytest.raises(ProviderExtractionError):
        await provider().generate_remedial_lesson(LESSON_CONTEXT)
