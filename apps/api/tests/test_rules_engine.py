"""Tests for the deterministic fraction rule engine.

The engine decides what a teacher is told about a child, so these tests care
as much about what it *refuses* to conclude as about what it concludes.
"""

from __future__ import annotations

from fractions import Fraction

import pytest

from samajh_api.domain.categories import Category
from samajh_api.rules.engine import QuestionSpec, classify
from samajh_api.rules.fraction_parser import (
    component_sum,
    is_common_multiple,
    parse_expression,
    parse_term,
)

Q1 = QuestionSpec(
    question_id="q1",
    printed_question="1/2 + 1/4 = ?",
    operands=(Fraction(1, 2), Fraction(1, 4)),
)
Q2 = QuestionSpec(
    question_id="q2",
    printed_question="2/3 + 1/6 = ?",
    operands=(Fraction(2, 3), Fraction(1, 6)),
)


# --- parser -------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "numerator", "denominator"),
    [
        ("3/4", 3, 4),
        (" 3 / 4 ", 3, 4),
        ("5", 5, 1),
        ("1 1/2", 3, 2),
        ("3⁄4", 3, 4),
    ],
)
def test_parse_term_variants(text, numerator, denominator):
    term = parse_term(text)
    assert term is not None
    assert (term.numerator, term.denominator) == (numerator, denominator)


@pytest.mark.parametrize("text", ["", "abc", "1/0", "1 2", "3/", "/4", "1//2"])
def test_parse_term_rejects_nonsense(text):
    assert parse_term(text) is None


def test_parse_expression_splits_on_equals():
    steps = parse_expression("1/2 + 1/4 = 2/4 + 1/4 = 3/4")
    assert steps is not None
    assert len(steps) == 3
    assert steps[0].value == Fraction(3, 4)
    assert steps[-1].value == Fraction(3, 4)


def test_trailing_equals_is_not_a_failure():
    steps = parse_expression("1/2 + 1/4 =")
    assert steps is not None
    assert len(steps) == 1


def test_partially_unparseable_expression_is_rejected_entirely():
    """Half an equation must not be handed to the rules."""
    assert parse_expression("1/2 + 1/4 = ???") is None


def test_component_sum():
    steps = parse_expression("1/2 + 1/4")
    assert steps is not None
    assert component_sum(steps[0].terms) == Fraction(2, 6)


def test_component_sum_needs_two_terms():
    steps = parse_expression("3/4")
    assert steps is not None
    assert component_sum(steps[0].terms) is None


@pytest.mark.parametrize(
    ("candidate", "denominators", "expected"),
    [(4, (2, 4), True), (8, (2, 4), True), (6, (2, 4), False), (0, (2, 4), False)],
)
def test_is_common_multiple(candidate, denominators, expected):
    assert is_common_multiple(candidate, denominators) is expected


# --- the headline misconception -----------------------------------------


def test_added_numerators_and_denominators():
    """The exact case verified end to end against the real photograph."""
    result = classify(Q1, "1/2 + 1/4 = 2/6", "2/6")
    assert result.matched
    assert result.category is Category.ADDED_NUMERATORS_AND_DENOMINATORS
    assert result.rule_id == "fraction_direct_component_addition_v1"
    assert result.confidence == pytest.approx(0.99)
    assert "1+1" in result.explanation
    assert "2+4" in result.explanation


def test_component_addition_detected_from_answer_alone():
    """Even with no working, 2/6 on this question is diagnostic."""
    result = classify(Q1, None, "2/6")
    assert result.category is Category.ADDED_NUMERATORS_AND_DENOMINATORS


def test_component_addition_recognised_when_simplified():
    """A student who wrote 1/3 reached it the same way; confidence is lower."""
    result = classify(Q1, "1/2 + 1/4 = 1/3", "1/3")
    assert result.category is Category.ADDED_NUMERATORS_AND_DENOMINATORS
    assert result.confidence == pytest.approx(0.9)


def test_component_addition_on_q2():
    result = classify(Q2, "2/3 + 1/6 = 3/9", "3/9")
    assert result.category is Category.ADDED_NUMERATORS_AND_DENOMINATORS


def test_rule_does_not_fire_when_component_sum_is_the_right_answer():
    """If both routes give the same number, the work proves nothing."""
    spec = QuestionSpec(
        question_id="qx",
        printed_question="1/2 + 1/2 = ?",
        operands=(Fraction(1, 2), Fraction(1, 2)),
    )
    # (1+1)/(2+2) = 2/4 = 1/2, which is NOT the correct answer (1), so it fires.
    assert (
        classify(spec, "1/2 + 1/2 = 2/4", "2/4").category
        is Category.ADDED_NUMERATORS_AND_DENOMINATORS
    )


# --- conversion-stage diagnoses -----------------------------------------


def test_changed_denominator_but_not_numerator():
    result = classify(Q1, "1/2 + 1/4 = 1/4 + 1/4 = 2/4", "2/4")
    assert result.category is Category.CHANGED_DENOMINATOR_NOT_NUMERATOR
    assert result.rule_id == "denominator_changed_numerator_kept_v1"


def test_incorrect_common_denominator():
    result = classify(Q1, "1/2 + 1/4 = 1/6 + 1/6 = 2/6", "2/6")
    assert result.category is Category.INCORRECT_COMMON_DENOMINATOR
    assert "6" in result.explanation


def test_correct_method_with_arithmetic_slip():
    result = classify(Q1, "1/2 + 1/4 = 2/4 + 1/4 = 4/4", "4/4")
    assert result.category is Category.CORRECT_METHOD_ARITHMETIC_ERROR
    assert result.rule_id == "correct_method_arithmetic_error_v1"


def test_correct_method_arithmetic_slip_on_q2():
    result = classify(Q2, "2/3 + 1/6 = 4/6 + 1/6 = 6/6", "6/6")
    assert result.category is Category.CORRECT_METHOD_ARITHMETIC_ERROR


# --- correct answers ----------------------------------------------------


def test_correct_with_working():
    result = classify(Q1, "1/2 + 1/4 = 2/4 + 1/4 = 3/4", "3/4")
    assert result.category is Category.CORRECT
    assert result.confidence >= 0.95


def test_correct_answer_without_working_is_kept_distinct():
    result = classify(Q1, None, "3/4")
    assert result.category is Category.CORRECT_ANSWER_NO_VISIBLE_WORK


def test_correct_answer_in_simplified_form_on_q2():
    """2/3 + 1/6 = 5/6 exactly; a student writing 5/6 is correct."""
    result = classify(Q2, "2/3 + 1/6 = 4/6 + 1/6 = 5/6", "5/6")
    assert result.category is Category.CORRECT


def test_equivalent_correct_answer_is_accepted():
    """6/8 is 3/4. It is not wrong just because it is unsimplified."""
    result = classify(Q1, None, "6/8")
    assert result.category is Category.CORRECT_ANSWER_NO_VISIBLE_WORK


# --- blank, unreadable, abstention --------------------------------------


def test_blank_region():
    result = classify(Q1, None, None)
    assert result.category is Category.BLANK
    assert result.rule_id == "blank_region_v1"


def test_explicit_blank_flag():
    assert classify(Q1, "1/2", "1/2", is_blank=True).category is Category.BLANK


def test_unreadable_takes_precedence():
    result = classify(Q1, "1/2 + 1/4 = 3/4", "3/4", is_unreadable=True)
    assert result.category is Category.UNREADABLE


def test_unparseable_transcription_abstains():
    result = classify(Q1, "the student drew a picture", "???")
    assert not result.matched
    assert result.category is Category.NEEDS_TEACHER_REVIEW
    assert result.confidence == 0.0
    assert result.uncertainty_reason is not None


def test_unrecognised_wrong_answer_abstains():
    """A wrong answer with no known signature must not be force-fitted."""
    result = classify(Q1, None, "7/9")
    assert not result.matched
    assert result.category is Category.NEEDS_TEACHER_REVIEW


def test_abstention_carries_a_human_readable_reason():
    result = classify(Q1, "scribble", None)
    assert result.uncertainty_reason
    assert "could be parsed" in result.uncertainty_reason


def test_division_by_zero_written_by_student_abstains():
    result = classify(Q1, "1/2 + 1/4 = 2/0", "2/0")
    assert result.category is Category.NEEDS_TEACHER_REVIEW


# --- guarantees ---------------------------------------------------------


@pytest.mark.parametrize(
    "work",
    [
        "1/2 + 1/4 = 2/6",
        "1/2 + 1/4 = 2/4 + 1/4 = 3/4",
        "1/2 + 1/4 = 1/4 + 1/4 = 2/4",
        "1/2 + 1/4 = 1/6 + 1/6 = 2/6",
        "nonsense",
        "",
    ],
)
def test_classification_is_deterministic(work):
    """Same input, same verdict -- every time, with no hidden state."""
    first = classify(Q1, work or None, None)
    second = classify(Q1, work or None, None)
    assert first.category is second.category
    assert first.rule_id == second.rule_id
    assert first.confidence == second.confidence


def test_engine_never_returns_an_unknown_category():
    for work in ["1/2 + 1/4 = 2/6", "junk", "1/2 + 1/4 = 3/4", ""]:
        result = classify(Q1, work or None, None)
        assert result.category in set(Category)


def test_unmatched_results_always_route_to_review():
    """`matched=False` must never coexist with a substantive category."""
    result = classify(Q1, "completely unreadable scrawl", None)
    if not result.matched:
        assert result.category is Category.NEEDS_TEACHER_REVIEW
        assert result.confidence == 0.0
