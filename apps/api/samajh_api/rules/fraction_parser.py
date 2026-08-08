"""Parsing of transcribed student arithmetic into exact rational terms.

The model hands us a *string* of what a child wrote. Before any rule can fire,
that string has to become numbers — and it has to do so without ever "fixing"
the student's work. `2/6` parses as two-sixths, never as one-third-because-
that-is-what-they-probably-meant.

Everything uses :class:`fractions.Fraction`, so comparisons are exact. Floating
point would make `1/3 + 1/6 == 1/2` a coin toss.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from fractions import Fraction

# Unicode variants children's handwriting gets transcribed with, plus the
# spellings a vision model tends to emit for an equals or plus sign.
_NORMALISE = {
    "⁄": "/",  # fraction slash
    "∕": "/",  # division slash
    "／": "/",  # fullwidth solidus
    "÷": "/",
    "＋": "+",
    "＝": "=",
    "≠": "=",  # "not equal" still marks a step boundary
    "–": "-",
    "—": "-",
}

_TERM_RE = re.compile(
    r"""^\s*
    (?:(?P<whole>\d+)\s+)?          # optional whole part of a mixed number
    (?P<num>\d+)                    # numerator (or a bare integer)
    (?:\s*/\s*(?P<den>\d+))?        # optional denominator
    \s*$""",
    re.VERBOSE,
)


@dataclass(frozen=True)
class Term:
    """One addend exactly as the student wrote it."""

    numerator: int
    denominator: int
    literal: str

    @property
    def value(self) -> Fraction:
        return Fraction(self.numerator, self.denominator)

    @property
    def is_whole(self) -> bool:
        return self.denominator == 1 and "/" not in self.literal


@dataclass(frozen=True)
class Step:
    """One side of an equals sign: a sum of terms."""

    terms: tuple[Term, ...]
    literal: str

    @property
    def value(self) -> Fraction:
        return sum((t.value for t in self.terms), Fraction(0))

    @property
    def denominators(self) -> tuple[int, ...]:
        return tuple(t.denominator for t in self.terms)

    @property
    def numerators(self) -> tuple[int, ...]:
        return tuple(t.numerator for t in self.terms)

    @property
    def is_single(self) -> bool:
        return len(self.terms) == 1


def normalise(text: str) -> str:
    """Fold unicode operator variants and collapse whitespace."""
    for source, target in _NORMALISE.items():
        text = text.replace(source, target)
    return re.sub(r"\s+", " ", text).strip()


def parse_term(text: str) -> Term | None:
    """Parse ``3``, ``3/4`` or ``1 1/2`` into a :class:`Term`."""
    literal = text.strip()
    match = _TERM_RE.match(normalise(literal))
    if not match:
        return None

    denominator = int(match["den"]) if match["den"] else 1
    if denominator == 0:
        # A child can write 1/0. It is not a number, and guessing what they
        # meant is exactly what this system must not do.
        return None

    numerator = int(match["num"])
    if match["whole"]:
        if not match["den"]:
            return None  # "1 2" is not a term we can interpret
        whole = int(match["whole"])
        numerator = whole * denominator + numerator

    return Term(numerator=numerator, denominator=denominator, literal=literal)


def parse_step(text: str) -> Step | None:
    """Parse ``2/4 + 1/4`` into a :class:`Step`, or ``None`` if unparseable."""
    literal = text.strip()
    if not literal:
        return None

    parts = list(normalise(literal).split("+"))
    if any(not p.strip() for p in parts):
        return None

    terms = []
    for part in parts:
        term = parse_term(part)
        if term is None:
            return None
        terms.append(term)

    return Step(terms=tuple(terms), literal=literal)


def parse_expression(text: str | None) -> list[Step] | None:
    """Split on ``=`` and parse each side.

    Returns ``None`` when *any* side fails to parse. A partially understood
    equation is more dangerous than an unparsed one: it invites a rule to fire
    on half the evidence.
    """
    if not text or not text.strip():
        return None

    normalised = normalise(text)
    # A trailing "=" is common ("1/2 + 1/4 =") and simply means the student
    # stopped there; it is not a parse failure.
    sides = [s for s in normalised.split("=") if s.strip()]
    if not sides:
        return None

    steps = []
    for side in sides:
        step = parse_step(side)
        if step is None:
            return None
        steps.append(step)

    return steps


def parse_first_valid(*candidates: str | None) -> list[Step] | None:
    """Return the first candidate string that parses cleanly."""
    for candidate in candidates:
        steps = parse_expression(candidate)
        if steps:
            return steps
    return None


def component_sum(terms: tuple[Term, ...]) -> Fraction | None:
    """The value a student gets by adding numerators and denominators separately.

    For ``1/2 + 1/4`` this is ``(1+1)/(2+4) = 2/6``. Returns ``None`` when the
    denominators sum to zero, which cannot happen for well-formed terms but is
    cheap to guard.
    """
    if len(terms) < 2:
        return None
    numerator = sum(t.numerator for t in terms)
    denominator = sum(t.denominator for t in terms)
    if denominator == 0:
        return None
    return Fraction(numerator, denominator)


def is_common_multiple(candidate: int, denominators: tuple[int, ...]) -> bool:
    """True when every original denominator divides ``candidate``."""
    if candidate <= 0:
        return False
    return all(d != 0 and candidate % d == 0 for d in denominators)
