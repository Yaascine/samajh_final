"""Tests for radar aggregation and combined confidence.

The radar tests centre on one property: a result the system is unsure about
must never move a percentage. Getting that wrong would let Samajh report a
confident-looking number that is partly composed of its own confusion.
"""

from __future__ import annotations

import pytest
from sqlmodel import Session, SQLModel, create_engine

from samajh_api.ai.schemas import ExtractionResult
from samajh_api.domain.categories import Category
from samajh_api.models.entities import (
    ClassSession,
    ProcessingStatus,
    QuestionResult,
    ResultStatus,
    SchoolClass,
    Teacher,
    Ticket,
)
from samajh_api.rules.engine import RuleMatch
from samajh_api.ai.fallback_lesson import fallback_lesson
from samajh_api.services import confidence, lessons, radar


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False})
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


@pytest.fixture
def session_id(db: Session) -> int:
    teacher = Teacher(display_name="Demo Teacher")
    db.add(teacher)
    db.commit()
    db.refresh(teacher)

    school_class = SchoolClass(teacher_id=teacher.id, name="5-A")
    db.add(school_class)
    db.commit()
    db.refresh(school_class)

    class_session = ClassSession(class_id=school_class.id)
    db.add(class_session)
    db.commit()
    db.refresh(class_session)
    return class_session.id


def add_result(
    db: Session,
    session_id: int,
    code: str,
    category: Category,
    *,
    original: Category | None = None,
    status: ResultStatus = ResultStatus.CONFIRMED,
    question_id: str = "q1",
) -> QuestionResult:
    ticket = Ticket(
        session_id=session_id,
        anonymous_ticket_code=code,
        processing_status=ProcessingStatus.PROCESSED,
    )
    db.add(ticket)
    db.commit()
    db.refresh(ticket)

    result = QuestionResult(
        ticket_id=ticket.id,
        question_id=question_id,
        original_category=original or category,
        current_category=category,
        status=status,
    )
    db.add(result)
    db.commit()
    db.refresh(result)
    return result


# --- radar --------------------------------------------------------------


def test_empty_session_reports_zeroes_not_errors(db, session_id):
    result = radar.compute_radar(db, session_id)
    assert result.results_total == 0
    assert result.correct_percentage == 0.0
    assert result.largest_misconception is None
    assert result.slices == []


def test_shares_are_computed_over_confirmed_results_only(db, session_id):
    """The central honesty property of the radar."""
    for i in range(4):
        add_result(db, session_id, f"A{i}", Category.ADDED_NUMERATORS_AND_DENOMINATORS)
    for i in range(4):
        add_result(db, session_id, f"C{i}", Category.CORRECT)
    # Six unresolved results that must not touch the percentages.
    for i in range(6):
        add_result(
            db,
            session_id,
            f"R{i}",
            Category.NEEDS_TEACHER_REVIEW,
            status=ResultStatus.NEEDS_REVIEW,
        )

    result = radar.compute_radar(db, session_id)

    assert result.results_total == 14
    assert result.results_confirmed == 8
    assert result.needs_review_count == 6
    # 4/8, not 4/14 -- the unreviewed results are reported, never averaged in.
    assert result.largest_misconception_share == pytest.approx(0.5)
    assert result.correct_percentage == pytest.approx(0.5)
    assert result.has_unreviewed is True


def test_unreadable_results_are_excluded_from_shares(db, session_id):
    add_result(db, session_id, "A1", Category.ADDED_NUMERATORS_AND_DENOMINATORS)
    add_result(db, session_id, "U1", Category.UNREADABLE)

    result = radar.compute_radar(db, session_id)
    assert result.unreadable_count == 1
    assert result.results_confirmed == 1
    assert result.largest_misconception_share == pytest.approx(1.0)


def test_excluded_results_do_not_count(db, session_id):
    add_result(db, session_id, "A1", Category.ADDED_NUMERATORS_AND_DENOMINATORS)
    add_result(db, session_id, "X1", Category.CORRECT, status=ResultStatus.EXCLUDED)

    result = radar.compute_radar(db, session_id)
    assert result.results_confirmed == 1
    assert result.correct_percentage == 0.0


def test_misconceptions_sort_before_correct_and_largest_first(db, session_id):
    add_result(db, session_id, "C1", Category.CORRECT)
    add_result(db, session_id, "C2", Category.CORRECT)
    add_result(db, session_id, "C3", Category.CORRECT)
    add_result(db, session_id, "A1", Category.ADDED_NUMERATORS_AND_DENOMINATORS)
    add_result(db, session_id, "I1", Category.INCORRECT_COMMON_DENOMINATOR)
    add_result(db, session_id, "I2", Category.INCORRECT_COMMON_DENOMINATOR)

    result = radar.compute_radar(db, session_id)
    ordering = [s.category for s in result.slices]

    assert ordering[0] is Category.INCORRECT_COMMON_DENOMINATOR  # 2 beats 1
    assert ordering[1] is Category.ADDED_NUMERATORS_AND_DENOMINATORS
    assert ordering[-1] is Category.CORRECT  # correct is never the headline
    assert result.largest_misconception is Category.INCORRECT_COMMON_DENOMINATOR


def test_override_moves_a_result_into_the_percentages(db, session_id):
    """A teacher resolving a review item must change the radar immediately."""
    add_result(db, session_id, "A1", Category.ADDED_NUMERATORS_AND_DENOMINATORS)
    pending = add_result(
        db,
        session_id,
        "R1",
        Category.NEEDS_TEACHER_REVIEW,
        status=ResultStatus.NEEDS_REVIEW,
    )

    before = radar.compute_radar(db, session_id)
    assert before.results_confirmed == 1
    assert before.correct_percentage == 0.0

    pending.current_category = Category.CORRECT
    pending.status = ResultStatus.OVERRIDDEN
    db.add(pending)
    db.commit()

    after = radar.compute_radar(db, session_id)
    assert after.results_confirmed == 2
    assert after.correct_percentage == pytest.approx(0.5)
    assert after.teacher_correction_count == 1
    assert after.has_unreviewed is False


def test_correct_answer_without_working_counts_as_correct(db, session_id):
    add_result(db, session_id, "W1", Category.CORRECT_ANSWER_NO_VISIBLE_WORK)
    result = radar.compute_radar(db, session_id)
    assert result.correct_percentage == pytest.approx(1.0)
    # ...but it is not a misconception, so it must not become the headline.
    assert result.largest_misconception is None


def test_per_question_breakdown(db, session_id):
    add_result(
        db,
        session_id,
        "T1",
        Category.ADDED_NUMERATORS_AND_DENOMINATORS,
        question_id="q1",
    )
    add_result(db, session_id, "T2", Category.CORRECT, question_id="q2")

    result = radar.compute_radar(db, session_id)
    assert [q.question_id for q in result.per_question] == ["q1", "q2"]
    assert result.per_question[0].confirmed_count == 1


def test_lesson_is_blocked_until_something_is_confirmed(db, session_id):
    empty = radar.compute_radar(db, session_id)
    ready, reason = radar.lesson_ready(empty)
    assert ready is False
    assert reason is not None

    add_result(db, session_id, "A1", Category.ADDED_NUMERATORS_AND_DENOMINATORS)
    ready, reason = radar.lesson_ready(radar.compute_radar(db, session_id))
    assert ready is True
    assert reason is None


def test_lesson_blocked_when_class_has_no_misconception(db, session_id):
    add_result(db, session_id, "C1", Category.CORRECT)
    ready, reason = radar.lesson_ready(radar.compute_radar(db, session_id))
    assert ready is False
    assert "misconception" in reason


def test_lesson_context_never_includes_unresolved_work(db, session_id):
    confirmed = add_result(db, session_id, "A1", Category.ADDED_NUMERATORS_AND_DENOMINATORS)
    confirmed.visible_work = "1/2 + 1/4 = 2/6"
    unresolved = add_result(
        db,
        session_id,
        "R1",
        Category.ADDED_NUMERATORS_AND_DENOMINATORS,
        status=ResultStatus.NEEDS_REVIEW,
    )
    unresolved.visible_work = "unresolved free text"
    db.add(confirmed)
    db.add(unresolved)
    db.commit()
    context = lessons.build_context(db, session_id, radar.compute_radar(db, session_id), "ur")
    assert context.example_student_work == ["1/2 + 1/4 = 2/6"]


def test_deterministic_english_fallback_has_strict_five_minute_shape(db, session_id):
    add_result(db, session_id, "A1", Category.ADDED_NUMERATORS_AND_DENOMINATORS)
    context = lessons.build_context(db, session_id, radar.compute_radar(db, session_id), "en")
    plan = fallback_lesson(context)
    assert plan.language == "en"
    assert plan.total_duration_seconds == 300
    assert len(plan.questions_to_ask_urdu) == 2
    assert plan.learning_objective_urdu and plan.expected_answer


# --- confidence ---------------------------------------------------------

CLEAR = ExtractionResult.model_validate(
    {
        "visible_work": "1/2 + 1/4 = 2/6",
        "final_answer": "2/6",
        "readability": "clear",
        "provider_confidence": 0.95,
    }
)
MATCH = RuleMatch(
    matched=True,
    category=Category.ADDED_NUMERATORS_AND_DENOMINATORS,
    confidence=0.99,
    explanation="component addition",
    rule_id="fraction_direct_component_addition_v1",
)


def test_clean_read_clears_the_threshold():
    score = confidence.calculate(CLEAR, MATCH)
    assert score.combined >= 0.85
    assert confidence.meets_threshold(score.combined, 0.85)


def test_unreadable_extraction_sinks_the_score_to_zero():
    """A confident model on an unreadable crop must not survive averaging."""
    unreadable = CLEAR.model_copy(update={"readability": "unreadable"})
    score = confidence.calculate(unreadable, MATCH)
    assert score.combined == 0.0
    assert not confidence.meets_threshold(score.combined, 0.85)


def test_failed_extraction_is_zero_with_a_reason():
    score = confidence.calculate(None, MATCH, extraction_failed=True)
    assert score.combined == 0.0
    assert score.primary_reason is not None


def test_unmatched_rule_sinks_the_score():
    abstained = RuleMatch(
        matched=False,
        category=Category.NEEDS_TEACHER_REVIEW,
        confidence=0.0,
        explanation="no match",
        uncertainty_reason="No known error pattern.",
    )
    score = confidence.calculate(CLEAR, abstained)
    assert score.combined == 0.0
    assert "No known error pattern." in score.reasons


def test_blurry_image_drops_below_threshold():
    score = confidence.calculate(CLEAR, MATCH, quality={"blur_score": 30})
    assert not confidence.meets_threshold(score.combined, 0.85)
    assert any("blurry" in r for r in score.reasons)


@pytest.mark.parametrize(
    "quality",
    [{"brightness_score": 20}, {"brightness_score": 250}, {"glare_score": 0.6}],
)
def test_bad_lighting_drops_below_threshold(quality):
    score = confidence.calculate(CLEAR, MATCH, quality=quality)
    assert not confidence.meets_threshold(score.combined, 0.85)


def test_uncertain_characters_reduce_confidence():
    hedged = CLEAR.model_copy(update={"uncertain_characters": ["4", "9"]})
    score = confidence.calculate(hedged, MATCH)
    assert score.combined < confidence.calculate(CLEAR, MATCH).combined
    assert any("Uncertain character" in r for r in score.reasons)


def test_inconsistent_work_and_answer_is_penalised():
    """`... = 3/4` with final_answer `2/6` means one reading is wrong."""
    inconsistent = CLEAR.model_copy(
        update={"visible_work": "1/2 + 1/4 = 3/4", "final_answer": "2/6"}
    )
    score = confidence.calculate(inconsistent, MATCH)
    assert score.factors["consistency"] < 1.0
    assert not confidence.meets_threshold(score.combined, 0.85)


def test_equivalent_answer_forms_are_not_penalised():
    """`= 2/6` and `1/3` are the same number, not a contradiction."""
    equivalent = CLEAR.model_copy(update={"final_answer": "1/3"})
    score = confidence.calculate(equivalent, MATCH)
    assert score.factors["consistency"] == 1.0


def test_repair_retry_is_recorded_as_a_recovered_failure():
    score = confidence.calculate(CLEAR, MATCH, used_repair_retry=True)
    assert score.factors["repair_retry"] < 1.0
    assert score.combined < confidence.calculate(CLEAR, MATCH).combined


def test_partial_readability_alone_can_drop_below_threshold():
    partial = CLEAR.model_copy(update={"readability": "partial"})
    score = confidence.calculate(partial, MATCH)
    assert not confidence.meets_threshold(score.combined, 0.85)


def test_score_is_always_within_unit_range():
    for extraction in (CLEAR, CLEAR.model_copy(update={"provider_confidence": 1.0})):
        for quality in (None, {"blur_score": 10}, {"brightness_score": 255}):
            score = confidence.calculate(extraction, MATCH, quality=quality)
            assert 0.0 <= score.combined <= 1.0
