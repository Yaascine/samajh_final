"""Tests for the defensive Ollama response parser.

The parser is the single point where untrusted model output becomes trusted
application data, so the cases below are written around *how models actually
fail* rather than around the happy path: fenced JSON, prose padding, drafts
that get corrected mid-trace, truncated generations, and the specific
content-empty/thinking-populated shape observed on this machine.
"""

from __future__ import annotations

import pytest

from samajh_api.ai.json_extract import (
    iter_json_candidates,
    loads_lenient,
    parse_model_from_text,
    parse_ollama_message,
)
from samajh_api.ai.schemas import ExtractionResult, Readability

VALID_JSON = """
{
  "visible_work": "1/2 + 1/4 = 2/6",
  "final_answer": "2/6",
  "normalized_steps": ["1/2 + 1/4", "2/6"],
  "readability": "clear",
  "uncertain_characters": [],
  "provider_confidence": 0.95
}
"""


def message(content: str | None = None, thinking: str | None = None) -> dict:
    """Build an Ollama-shaped message dict."""
    return {"role": "assistant", "content": content, "thinking": thinking}


# --- transport selection ------------------------------------------------


def test_parses_valid_json_from_content():
    result, source = parse_ollama_message(message(content=VALID_JSON), ExtractionResult)
    assert source == "content"
    assert result is not None
    assert result.final_answer == "2/6"
    assert result.readability is Readability.CLEAR


def test_parses_json_from_thinking_when_content_empty():
    """The exact defect observed with qwen3-vl:8b on Ollama 0.32.5."""
    result, source = parse_ollama_message(
        message(content="", thinking=VALID_JSON), ExtractionResult
    )
    assert source == "thinking"
    assert result is not None
    assert result.visible_work == "1/2 + 1/4 = 2/6"


def test_parses_json_from_thinking_when_content_is_whitespace():
    result, source = parse_ollama_message(
        message(content="   \n\t ", thinking=VALID_JSON), ExtractionResult
    )
    assert source == "thinking"
    assert result is not None


def test_parses_json_from_thinking_when_content_missing_entirely():
    result, source = parse_ollama_message(
        {"role": "assistant", "thinking": VALID_JSON}, ExtractionResult
    )
    assert source == "thinking"
    assert result is not None


def test_malformed_content_falls_back_to_valid_thinking():
    result, source = parse_ollama_message(
        message(content="{ this is not json", thinking=VALID_JSON), ExtractionResult
    )
    assert source == "thinking"
    assert result is not None
    assert result.final_answer == "2/6"


def test_malformed_content_and_malformed_thinking_yields_none():
    result, source = parse_ollama_message(
        message(content="{oops", thinking="also {broken"), ExtractionResult
    )
    assert result is None
    assert source == "none"


def test_content_wins_over_thinking_when_both_valid():
    """Content is the documented transport; thinking is only a fallback."""
    thinking_variant = VALID_JSON.replace('"2/6"', '"9/9"')
    result, source = parse_ollama_message(
        message(content=VALID_JSON, thinking=thinking_variant), ExtractionResult
    )
    assert source == "content"
    assert result is not None
    assert result.final_answer == "2/6"


def test_empty_message_yields_none():
    assert parse_ollama_message(None, ExtractionResult) == (None, "none")
    assert parse_ollama_message({}, ExtractionResult) == (None, "none")


def test_non_string_fields_are_ignored_safely():
    result, source = parse_ollama_message(
        {"content": 42, "thinking": VALID_JSON}, ExtractionResult
    )
    assert source == "thinking"
    assert result is not None


# --- text shapes --------------------------------------------------------


def test_parses_json_inside_markdown_fence():
    text = f"```json\n{VALID_JSON}\n```"
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None
    assert result.final_answer == "2/6"


def test_parses_json_surrounded_by_prose():
    text = (
        "Looking at the image I can see the student's work.\n"
        f"{VALID_JSON}\n"
        "That is my final answer."
    )
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None
    assert result.visible_work == "1/2 + 1/4 = 2/6"


def test_last_valid_object_wins_in_draft_then_correct_trace():
    """Reasoning traces routinely draft an object then restate a fixed one."""
    draft = VALID_JSON.replace('"2/6"', '"2/8"')
    text = f"First guess:\n{draft}\nActually the denominator is 6:\n{VALID_JSON}"
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None
    assert result.final_answer == "2/6"


def test_braces_inside_strings_do_not_break_nesting():
    text = """
    {
      "visible_work": "student wrote } and { oddly",
      "final_answer": "3/4",
      "normalized_steps": [],
      "readability": "partial",
      "uncertain_characters": ["}"],
      "provider_confidence": 0.5
    }
    """
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None
    assert result.visible_work == "student wrote } and { oddly"
    assert result.final_answer == "3/4"


def test_escaped_quote_inside_string_is_handled():
    text = (
        '{"visible_work": "she wrote \\"half\\" here", "final_answer": "1/2",'
        ' "normalized_steps": [], "readability": "clear",'
        ' "uncertain_characters": [], "provider_confidence": 0.8}'
    )
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None
    assert result.visible_work == 'she wrote "half" here'


def test_nested_wrapper_object_is_unwrapped():
    """Some responses arrive as {"result": {...}}; the inner object still counts."""
    text = f'{{"result": {VALID_JSON}}}'
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None
    assert result.final_answer == "2/6"


def test_truncated_object_is_rejected_not_reconstructed():
    text = '{"visible_work": "1/2 + 1/4", "final_answer": "2/6"'
    assert parse_model_from_text(text, ExtractionResult) is None


def test_trailing_comma_is_repaired():
    text = (
        '{"visible_work": "1/2", "final_answer": "1/2", "normalized_steps": [],'
        ' "readability": "clear", "uncertain_characters": [],'
        ' "provider_confidence": 0.9,}'
    )
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None
    assert result.final_answer == "1/2"


def test_trailing_comma_inside_string_is_preserved():
    text = (
        '{"visible_work": "a,}b", "final_answer": null, "normalized_steps": [],'
        ' "readability": "partial", "uncertain_characters": [],'
        ' "provider_confidence": 0.4}'
    )
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None
    assert result.visible_work == "a,}b"


def test_empty_and_none_text_yield_nothing():
    assert parse_model_from_text("", ExtractionResult) is None
    assert parse_model_from_text(None, ExtractionResult) is None
    assert list(iter_json_candidates(None)) == []


def test_json_array_root_is_not_accepted():
    assert parse_model_from_text('[{"a": 1}]', ExtractionResult) is None


def test_loads_lenient_returns_none_for_unrepairable():
    assert loads_lenient("{not json at all") is None


def test_candidate_scan_is_bounded():
    """A pathological trace must not cause unbounded validation work."""
    text = "{}" * 500
    assert len(list(iter_json_candidates(text))) <= 64


# --- schema validation --------------------------------------------------


def test_missing_optional_fields_use_defaults():
    result = parse_model_from_text('{"readability": "clear"}', ExtractionResult)
    assert result is not None
    assert result.visible_work is None
    assert result.normalized_steps == []
    assert result.provider_confidence == 0.0


def test_invalid_enum_value_is_rejected():
    text = '{"readability": "mostly-fine", "final_answer": "1/2"}'
    assert parse_model_from_text(text, ExtractionResult) is None


def test_enum_case_and_spacing_are_normalised():
    result = parse_model_from_text('{"readability": " Clear "}', ExtractionResult)
    assert result is not None
    assert result.readability is Readability.CLEAR


@pytest.mark.parametrize(
    ("raw", "expected"),
    [(0.85, 0.85), (85, 0.85), ("85%", 0.85), (1, 1.0), (0, 0.0), (None, 0.0)],
)
def test_confidence_is_normalised_onto_unit_range(raw, expected):
    """A model answering `85` must not be read as maximum confidence."""
    result = ExtractionResult.model_validate(
        {"readability": "clear", "provider_confidence": raw}
    )
    assert result.provider_confidence == pytest.approx(expected)


def test_confidence_above_100_is_rejected():
    with pytest.raises(Exception):
        ExtractionResult.model_validate(
            {"readability": "clear", "provider_confidence": 250}
        )


def test_null_lists_become_empty_lists():
    result = ExtractionResult.model_validate(
        {
            "readability": "clear",
            "normalized_steps": None,
            "uncertain_characters": None,
        }
    )
    assert result.normalized_steps == []
    assert result.uncertain_characters == []


def test_bare_string_is_accepted_where_list_expected():
    result = ExtractionResult.model_validate(
        {"readability": "clear", "normalized_steps": "1/2 + 1/4"}
    )
    assert result.normalized_steps == ["1/2 + 1/4"]


@pytest.mark.parametrize("blank", ["", "   ", "null", "None", "n/a"])
def test_placeholder_answers_become_none(blank):
    """`"null"` as a string must not be treated as a student's answer."""
    result = ExtractionResult.model_validate(
        {"readability": "clear", "final_answer": blank}
    )
    assert result.final_answer is None


def test_extra_fields_are_ignored():
    text = '{"readability": "clear", "confidence_notes": "unused", "extra": 1}'
    result = parse_model_from_text(text, ExtractionResult)
    assert result is not None


def test_usable_transcription_requires_readable_content():
    unreadable = ExtractionResult.model_validate(
        {"readability": "unreadable", "visible_work": "1/2"}
    )
    assert not unreadable.has_usable_transcription()

    blank = ExtractionResult.model_validate({"readability": "clear"})
    assert not blank.has_usable_transcription()

    good = ExtractionResult.model_validate(
        {"readability": "partial", "final_answer": "2/6"}
    )
    assert good.has_usable_transcription()
