"""Defensive extraction of a schema-valid JSON object from noisy LLM output.

The installed vision model (``qwen3-vl:8b`` on Ollama 0.32.5) has been observed
to place its structured answer inside ``message.thinking`` while leaving
``message.content`` empty -- even when the request sets ``think: false``.
It may also wrap JSON in Markdown fences, surround it with prose, or emit
several draft objects before the final one.

This module deliberately avoids regular-expression "JSON finding". A regex
cannot correctly track brace nesting inside string literals, so it will happily
truncate an object at a ``}`` that lives inside ``"a}b"``. Instead we run a
small string-aware scanner that yields genuinely balanced candidate objects.

Nothing here interprets the *meaning* of the text. Chain-of-thought prose that
surrounds a candidate is discarded and never returned to a caller, so teacher
facing code paths cannot accidentally surface raw model reasoning.
"""

from __future__ import annotations

from typing import Iterator, TypeVar

import json

from pydantic import BaseModel, ValidationError

TModel = TypeVar("TModel", bound=BaseModel)

# A thinking trace can be long. Scanning is linear, but validating thousands of
# nested candidates is not useful work -- the real answer is never the 200th
# object in a trace.
MAX_CANDIDATES = 64


def _scan_balanced_objects(text: str) -> Iterator[tuple[int, int]]:
    """Yield ``(start, end)`` spans of balanced ``{...}`` objects at depth 0.

    The scanner tracks JSON string state so braces, quotes and escapes inside
    string literals never affect nesting depth. Spans are yielded in the order
    their opening brace appears.
    """
    depth = 0
    start = -1
    in_string = False
    escaped = False

    for i, ch in enumerate(text):
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue

        if ch == '"':
            in_string = True
        elif ch == "{":
            if depth == 0:
                start = i
            depth += 1
        elif ch == "}":
            if depth > 0:
                depth -= 1
                if depth == 0 and start != -1:
                    yield start, i + 1
                    start = -1

    # An unterminated object (truncated generation) yields nothing: we would
    # rather abstain than reconstruct a half-written answer.


def _strip_trailing_commas(text: str) -> str:
    """Remove ``,`` that immediately precedes ``}`` or ``]``, ignoring strings.

    This is the single repair we apply to malformed JSON. Trailing commas are
    by far the most common syntax error in LLM output and removing one cannot
    change the meaning of an otherwise-valid document.
    """
    out: list[str] = []
    in_string = False
    escaped = False

    for i, ch in enumerate(text):
        if in_string:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue

        if ch == '"':
            in_string = True
            out.append(ch)
        elif ch == ",":
            stripped = text[i + 1 :].lstrip()
            if stripped[:1] in ("}", "]"):
                continue  # drop the comma
            out.append(ch)
        else:
            out.append(ch)

    return "".join(out)


def iter_json_candidates(text: str | None) -> Iterator[str]:
    """Yield candidate JSON object substrings, outermost first then nested.

    Ordering matters. A response shaped ``{"result": {...}}`` should first be
    tried whole (in case the schema *is* the wrapper), and only then should the
    inner object be tried. Draft-then-refine traces are handled by the caller,
    which prefers the last candidate that validates.
    """
    if not text:
        return

    emitted = 0
    frontier = [text]

    while frontier and emitted < MAX_CANDIDATES:
        layer = frontier
        frontier = []
        for chunk in layer:
            for start, end in _scan_balanced_objects(chunk):
                if emitted >= MAX_CANDIDATES:
                    return
                candidate = chunk[start:end]
                emitted += 1
                yield candidate
                # Descend one level for the next pass.
                inner = candidate[1:-1]
                if "{" in inner:
                    frontier.append(inner)


def loads_lenient(candidate: str) -> object | None:
    """Parse one candidate, applying the trailing-comma repair as a fallback."""
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        pass

    repaired = _strip_trailing_commas(candidate)
    if repaired == candidate:
        return None
    try:
        return json.loads(repaired)
    except json.JSONDecodeError:
        return None


def parse_model_from_text(text: str | None, model_cls: type[TModel]) -> TModel | None:
    """Return the last schema-valid instance of ``model_cls`` found in ``text``.

    The *last* valid candidate wins because reasoning traces characteristically
    draft an object, notice a problem, and restate a corrected one. In ordinary
    single-object responses first and last are the same thing.
    """
    best: TModel | None = None

    for candidate in iter_json_candidates(text):
        payload = loads_lenient(candidate)
        if not isinstance(payload, dict):
            continue
        try:
            best = model_cls.model_validate(payload)
        except ValidationError:
            continue

    return best


def parse_ollama_message(
    message: dict[str, object] | None,
    model_cls: type[TModel],
) -> tuple[TModel | None, str]:
    """Extract a validated model from an Ollama ``/api/chat`` message.

    Returns ``(instance_or_None, source)`` where ``source`` is one of
    ``"content"``, ``"thinking"`` or ``"none"``. The source is a safe
    diagnostic -- it names *where* the JSON was found and never leaks the
    reasoning text itself.
    """
    if not message:
        return None, "none"

    raw_content = message.get("content")
    content = raw_content.strip() if isinstance(raw_content, str) else ""
    if content:
        parsed = parse_model_from_text(content, model_cls)
        if parsed is not None:
            return parsed, "content"

    # Observed qwen3-vl behaviour: structured answer lands in `thinking`
    # despite `think: false`. Treat it as a legitimate transport, but only
    # ever surface the validated object -- never the surrounding trace.
    raw_thinking = message.get("thinking")
    thinking = raw_thinking.strip() if isinstance(raw_thinking, str) else ""
    if thinking:
        parsed = parse_model_from_text(thinking, model_cls)
        if parsed is not None:
            return parsed, "thinking"

    return None, "none"
