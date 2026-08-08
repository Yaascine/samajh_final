"""Deterministic classification of fraction-addition work.

This is where a transcription becomes a conclusion, and it is deliberately
ordinary Python. A teacher trainer can read `1/2 + 1/4 = 2/6` -> "added
numerators and denominators" and check the reasoning; the same claim coming
from a language model is unauditable and unrepeatable.

Two principles run through every rule:

* **Abstain by default.** Any shape the rules do not positively recognise
  becomes ``NEEDS_TEACHER_REVIEW``. There is no "closest match" fallback.
* **Diagnose the method, not just the answer.** A student who converts
  correctly and then slips on the final addition has a different need from one
  who added the denominators, even though both wrote a wrong answer.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from fractions import Fraction

from samajh_api.domain.categories import Category
from samajh_api.rules.fraction_parser import (
    Step,
    component_sum,
    is_common_multiple,
    parse_first_valid,
)


@dataclass(frozen=True)
class QuestionSpec:
    """The printed question, as mathematics rather than as text."""

    question_id: str
    printed_question: str
    operands: tuple[Fraction, ...]
    expects_working: bool = True

    @property
    def correct_answer(self) -> Fraction:
        return sum(self.operands, Fraction(0))

    @property
    def operand_denominators(self) -> tuple[int, ...]:
        return tuple(op.denominator for op in self.operands)


@dataclass
class RuleMatch:
    """The outcome of running the engine over one answer."""

    matched: bool
    category: Category
    confidence: float
    explanation: str
    rule_id: str | None = None
    uncertainty_reason: str | None = None
    parsed_steps: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "matched": self.matched,
            "rule_id": self.rule_id,
            "category": self.category.value,
            "confidence": self.confidence,
            "explanation": self.explanation,
        }


def _abstain(reason: str, rule_id: str | None = None) -> RuleMatch:
    """Every uncertain path funnels through here, so none of them can drift."""
    return RuleMatch(
        matched=False,
        category=Category.NEEDS_TEACHER_REVIEW,
        confidence=0.0,
        explanation="The rules could not classify this answer with confidence.",
        rule_id=rule_id,
        uncertainty_reason=reason,
    )


def _values_equal(left: Fraction, right: Fraction) -> bool:
    """Exact rational comparison. `2/6` and `1/3` are the same number."""
    return left == right


def classify(
    spec: QuestionSpec,
    visible_work: str | None,
    final_answer: str | None,
    *,
    is_blank: bool = False,
    is_unreadable: bool = False,
) -> RuleMatch:
    """Classify one answer against its question.

    ``visible_work`` is preferred over ``final_answer`` because the working is
    what reveals the method; the answer alone can only ever distinguish right
    from wrong.
    """
    if is_unreadable:
        return RuleMatch(
            matched=True,
            category=Category.UNREADABLE,
            confidence=1.0,
            explanation="The handwriting could not be read.",
            rule_id="readability_unreadable_v1",
        )

    if is_blank or not (visible_work or final_answer):
        return RuleMatch(
            matched=True,
            category=Category.BLANK,
            confidence=1.0,
            explanation="Nothing was written in this region.",
            rule_id="blank_region_v1",
        )

    steps = parse_first_valid(visible_work, final_answer)
    if not steps:
        return _abstain(
            "No mathematical expression could be parsed from the transcription.",
            rule_id="parse_failed_v1",
        )

    parsed = [step.literal for step in steps]
    answer_step = steps[-1]

    # A student who wrote only "2/6" gave us an answer with no method. One who
    # wrote "1/2 + 1/4 = 2/6" gave us both.
    has_working = len(steps) > 1

    # --- conversion-stage diagnoses ------------------------------------
    # Deliberately checked FIRST. When a student shows an intermediate sum,
    # that working reveals the method directly, and directly-observed method
    # always beats inferring one from the shape of the answer. Without this
    # ordering, `1/2 + 1/4 = 1/6 + 1/6 = 2/6` is misreported as component
    # addition -- the final answer happens to match -- when the student's own
    # working shows they were attempting a common denominator and chose a
    # wrong one. The reteach for those two errors is not the same.
    if has_working:
        match = _rule_conversion_errors(spec, steps, answer_step, parsed)
        if match:
            return match

    # --- the headline misconception ------------------------------------
    match = _rule_component_addition(spec, steps, answer_step, parsed)
    if match:
        return match

    # --- correct answers ------------------------------------------------
    if _values_equal(answer_step.value, spec.correct_answer):
        if has_working:
            return RuleMatch(
                matched=True,
                category=Category.CORRECT,
                confidence=0.97,
                explanation=(
                    "The student converted to a common denominator and added "
                    "correctly, with working shown."
                ),
                rule_id="correct_with_working_v1",
                parsed_steps=parsed,
            )
        return RuleMatch(
            matched=True,
            category=Category.CORRECT_ANSWER_NO_VISIBLE_WORK,
            confidence=0.9,
            explanation=(
                "The final answer is correct but no working is visible, so the "
                "method cannot be confirmed."
            ),
            rule_id="correct_answer_no_work_v1",
            parsed_steps=parsed,
        )

    # Wrong answer, no recognised method signature. Do not invent a diagnosis.
    return _abstain(
        "The answer is incorrect but does not match any known error pattern.",
        rule_id="unrecognised_error_v1",
    )


# Yes/No tokens as they appear on a Grade 5 ticket, in English, Urdu, and
# romanised Urdu. This is a *checkbox*, not free prose, which is why matching
# it deterministically is reliable in a way judging an explanation is not.
_YES_TOKENS = {"yes", "y", "haan", "han", "ji", "ہاں", "جی", "جی ہاں"}
_NO_TOKENS = {"no", "n", "nahi", "nahin", "نہیں", "نہ"}


def classify_judgement(
    spec: QuestionSpec,
    choice: str | None,
    explanation: str | None,
    *,
    claimed_answer: Fraction,
    is_blank: bool = False,
    is_unreadable: bool = False,
) -> RuleMatch:
    """Classify a "is this other student correct?" question.

    Only the Yes/No choice is judged. The written explanation is stored as
    evidence and shown to the teacher, but no rule attempts to grade prose --
    a Grade 5 child explaining fractions in Urdu is not something this system
    can mark, and pretending otherwise would manufacture false conclusions.
    """
    if is_unreadable:
        return RuleMatch(
            matched=True,
            category=Category.UNREADABLE,
            confidence=1.0,
            explanation="The response could not be read.",
            rule_id="readability_unreadable_v1",
        )

    if is_blank or not (choice or explanation):
        return RuleMatch(
            matched=True,
            category=Category.BLANK,
            confidence=1.0,
            explanation="Nothing was written in this region.",
            rule_id="blank_region_v1",
        )

    token = (choice or "").strip().lower().rstrip(".!،۔")
    ali_is_right = claimed_answer == spec.correct_answer

    if token in _NO_TOKENS:
        category = Category.CORRECT if not ali_is_right else Category.NEEDS_TEACHER_REVIEW
        if category is Category.CORRECT:
            return RuleMatch(
                matched=True,
                category=Category.CORRECT,
                confidence=0.93,
                explanation=(
                    "The student correctly identified that the worked example "
                    "is wrong."
                ),
                rule_id="judgement_rejected_wrong_example_v1",
                parsed_steps=[token],
            )

    if token in _YES_TOKENS and not ali_is_right:
        # Endorsing a/b + c/d = (a+c)/(b+d) is the same misconception as
        # producing it, so it belongs in the same radar bar.
        return RuleMatch(
            matched=True,
            category=Category.ADDED_NUMERATORS_AND_DENOMINATORS,
            confidence=0.9,
            explanation=(
                "The student agreed that adding numerators and denominators "
                "separately gives a correct answer."
            ),
            rule_id="judgement_endorsed_component_addition_v1",
            parsed_steps=[token],
        )

    return _abstain(
        "The Yes/No choice could not be read clearly.",
        rule_id="judgement_unclear_choice_v1",
    )


def _rule_component_addition(
    spec: QuestionSpec,
    steps: list[Step],
    answer_step: Step,
    parsed: list[str],
) -> RuleMatch | None:
    """``a/b + c/d = (a+c)/(b+d)`` -- the dominant Grade 5 misconception."""
    if not answer_step.is_single:
        return None

    # Prefer the operands the student actually wrote; fall back to the printed
    # question when they only recorded an answer.
    source_terms = steps[0].terms if len(steps[0].terms) > 1 else None
    if source_terms is not None:
        expected_component = component_sum(source_terms)
        denominators = steps[0].denominators
        numerators = steps[0].numerators
    else:
        denominators = spec.operand_denominators
        numerators = tuple(op.numerator for op in spec.operands)
        expected_component = Fraction(sum(numerators), sum(denominators))

    if expected_component is None:
        return None

    if not _values_equal(answer_step.value, expected_component):
        return None

    # If the component sum happens to equal the true answer, this rule proves
    # nothing about the student's method.
    if _values_equal(expected_component, spec.correct_answer):
        return None

    # Compare against the *unreduced* sums. `Fraction` normalises 2/6 to 1/3,
    # so checking `expected_component.numerator` would mean a student who
    # literally wrote "2/6" scored as a merely-equivalent match and lost
    # confidence they had earned.
    literal_match = answer_step.terms[0].numerator == sum(
        numerators
    ) and answer_step.terms[0].denominator == sum(denominators)

    return RuleMatch(
        matched=True,
        category=Category.ADDED_NUMERATORS_AND_DENOMINATORS,
        # A literal match (wrote exactly 2/6) is stronger evidence than an
        # equivalent one (wrote 1/3), which could have arrived another way.
        confidence=0.99 if literal_match else 0.9,
        explanation=(
            "The student added the numerators together and the denominators "
            f"together: {'+'.join(str(n) for n in numerators)} over "
            f"{'+'.join(str(d) for d in denominators)}."
        ),
        rule_id="fraction_direct_component_addition_v1",
        parsed_steps=parsed,
    )


def _rule_conversion_errors(
    spec: QuestionSpec,
    steps: list[Step],
    answer_step: Step,
    parsed: list[str],
) -> RuleMatch | None:
    """Diagnose what happened at the common-denominator stage.

    Looks for an intermediate step that is still a *sum* -- that is the moment
    the student committed to a common denominator -- and compares it against
    the operands it was derived from.
    """
    intermediate = next((s for s in steps[1:] if len(s.terms) > 1), None)
    if intermediate is None:
        return None

    source = steps[0]
    if len(source.terms) != len(intermediate.terms):
        return None

    chosen = set(intermediate.denominators)
    if len(chosen) != 1:
        return None  # not a single common denominator; nothing to diagnose
    common = chosen.pop()

    original_denominators = source.denominators

    # Did they pick a denominator both originals divide into?
    if not is_common_multiple(common, original_denominators):
        return RuleMatch(
            matched=True,
            category=Category.INCORRECT_COMMON_DENOMINATOR,
            confidence=0.95,
            explanation=(
                f"The student used {common} as a common denominator, but "
                f"{' and '.join(str(d) for d in original_denominators)} do not "
                f"both divide into it."
            ),
            rule_id="incorrect_common_denominator_v1",
            parsed_steps=parsed,
        )

    # The denominator is valid. Did each numerator scale with it?
    unscaled = [
        (src, conv)
        for src, conv in zip(source.terms, intermediate.terms)
        if src.value != conv.value
    ]
    if unscaled:
        kept_numerator = any(
            src.numerator == conv.numerator and src.denominator != conv.denominator
            for src, conv in unscaled
        )
        if kept_numerator:
            return RuleMatch(
                matched=True,
                category=Category.CHANGED_DENOMINATOR_NOT_NUMERATOR,
                confidence=0.95,
                explanation=(
                    f"The student rewrote a fraction over {common} but left the "
                    "numerator unchanged, which changes the fraction's value."
                ),
                rule_id="denominator_changed_numerator_kept_v1",
                parsed_steps=parsed,
            )
        return _abstain(
            "A conversion step changed the value of a fraction in a way the "
            "rules do not recognise.",
            rule_id="unrecognised_conversion_v1",
        )

    # Conversion was correct throughout. Anything wrong after this point is
    # arithmetic, not conception.
    if not _values_equal(answer_step.value, spec.correct_answer):
        return RuleMatch(
            matched=True,
            category=Category.CORRECT_METHOD_ARITHMETIC_ERROR,
            confidence=0.94,
            explanation=(
                "The conversion to a common denominator is correct; the error "
                "appears in the addition or simplification that follows."
            ),
            rule_id="correct_method_arithmetic_error_v1",
            parsed_steps=parsed,
        )

    return RuleMatch(
        matched=True,
        category=Category.CORRECT,
        confidence=0.98,
        explanation=(
            "The student converted to a common denominator and added correctly."
        ),
        rule_id="correct_with_conversion_v1",
        parsed_steps=parsed,
    )
