"""Class-level aggregation: the misconception radar.

The one rule that governs this module: **unresolved results never become
percentages.** A ticket awaiting teacher review is not evidence of anything,
and folding it into a denominator would let the system dilute or inflate a
misconception share purely by being uncertain.

So the radar reports two different things side by side:

* shares computed over *confirmed* results only, and
* a plain count of how many results are still waiting on a human.

A teacher looking at "40% added denominators" can therefore also see "and 6 of
30 are still unreviewed", which is the honest picture.
"""

from __future__ import annotations

from collections import Counter

from pydantic import BaseModel, Field
from sqlmodel import Session, select

from samajh_api.domain.categories import (
    MISCONCEPTIONS,
    UNRESOLVED,
    Category,
    info,
)
from samajh_api.models.entities import (
    ClassSession,
    ProcessingStatus,
    QuestionResult,
    ResultStatus,
    Ticket,
)


class CategorySlice(BaseModel):
    """One bar on the radar."""

    category: Category
    label_en: str
    label_ur: str
    count: int
    #: Share of *confirmed* results, 0..1. Never includes unresolved results.
    share: float
    is_misconception: bool
    explanation_en: str
    remedial_focus_en: str


class QuestionRadar(BaseModel):
    """Radar for a single question."""

    question_id: str
    confirmed_count: int
    needs_review_count: int
    slices: list[CategorySlice] = Field(default_factory=list)


class SessionRadar(BaseModel):
    """Everything the radar screen needs for one session."""

    session_id: int
    tickets_captured: int
    tickets_processed: int
    results_total: int
    results_confirmed: int
    needs_review_count: int
    unreadable_count: int
    correct_percentage: float
    teacher_correction_count: int
    largest_misconception: Category | None = None
    largest_misconception_share: float = 0.0
    slices: list[CategorySlice] = Field(default_factory=list)
    per_question: list[QuestionRadar] = Field(default_factory=list)
    #: True when at least one result is still awaiting a human decision.
    has_unreviewed: bool = False


def _build_slices(categories: list[Category]) -> list[CategorySlice]:
    """Turn a list of confirmed categories into sorted, labelled bars."""
    counts = Counter(categories)
    total = sum(counts.values())

    slices = [
        CategorySlice(
            category=category,
            label_en=info(category).label_en,
            label_ur=info(category).label_ur,
            count=count,
            share=(count / total) if total else 0.0,
            is_misconception=info(category).is_misconception,
            explanation_en=info(category).explanation_en,
            remedial_focus_en=info(category).remedial_focus_en,
        )
        for category, count in counts.items()
    ]

    # Misconceptions first and largest first: the teacher's attention should
    # land on the biggest problem, not on the alphabetically first category.
    slices.sort(key=lambda s: (not s.is_misconception, -s.count, s.category.value))
    return slices


def _is_confirmed(result: QuestionResult) -> bool:
    """Whether a result may contribute to a percentage.

    Excluded tickets are out. Anything still sitting in an unresolved category
    is out, *even if* a teacher has touched it -- moving a result to
    ``UNREADABLE`` is a statement that it cannot be counted, not a decision
    about the student's understanding.
    """
    if result.status is ResultStatus.EXCLUDED:
        return False
    if result.current_category in UNRESOLVED:
        return False
    return result.status in (ResultStatus.CONFIRMED, ResultStatus.OVERRIDDEN)


def _per_question(results: list[QuestionResult]) -> list[QuestionRadar]:
    """Break the same aggregation down by question."""
    by_question: dict[str, list[QuestionResult]] = {}
    for result in results:
        by_question.setdefault(result.question_id, []).append(result)

    radars = []
    for question_id, group in sorted(by_question.items()):
        confirmed = [r for r in group if _is_confirmed(r)]
        radars.append(
            QuestionRadar(
                question_id=question_id,
                confirmed_count=len(confirmed),
                needs_review_count=len(group) - len(confirmed),
                slices=_build_slices([r.current_category for r in confirmed]),
            )
        )
    return radars


def compute_radar(db: Session, session_id: int) -> SessionRadar:
    """Aggregate one session's confirmed results into a radar."""
    tickets = list(db.exec(select(Ticket).where(Ticket.session_id == session_id)).all())
    ticket_ids = [t.id for t in tickets if t.id is not None]

    results: list[QuestionResult] = []
    if ticket_ids:
        results = list(
            db.exec(
                select(QuestionResult).where(QuestionResult.ticket_id.in_(ticket_ids))
            ).all()
        )

    confirmed = [r for r in results if _is_confirmed(r)]
    confirmed_categories = [r.current_category for r in confirmed]

    needs_review = sum(
        1
        for r in results
        if r.status is ResultStatus.NEEDS_REVIEW
        or r.current_category is Category.NEEDS_TEACHER_REVIEW
    )
    unreadable = sum(1 for r in results if r.current_category is Category.UNREADABLE)
    corrections = sum(1 for r in results if r.was_corrected)

    slices = _build_slices(confirmed_categories)

    correct_count = sum(
        1
        for c in confirmed_categories
        if c in (Category.CORRECT, Category.CORRECT_ANSWER_NO_VISIBLE_WORK)
    )
    correct_percentage = (
        correct_count / len(confirmed_categories) if confirmed_categories else 0.0
    )

    misconception_slices = [s for s in slices if s.category in MISCONCEPTIONS]
    largest = misconception_slices[0] if misconception_slices else None

    return SessionRadar(
        session_id=session_id,
        tickets_captured=len(tickets),
        tickets_processed=sum(
            1
            for t in tickets
            if t.processing_status
            in (ProcessingStatus.PROCESSED, ProcessingStatus.NEEDS_REVIEW)
        ),
        results_total=len(results),
        results_confirmed=len(confirmed),
        needs_review_count=needs_review,
        unreadable_count=unreadable,
        correct_percentage=round(correct_percentage, 4),
        teacher_correction_count=corrections,
        largest_misconception=largest.category if largest else None,
        largest_misconception_share=round(largest.share, 4) if largest else 0.0,
        slices=slices,
        per_question=_per_question(results),
        has_unreviewed=needs_review > 0,
    )


def lesson_ready(radar: SessionRadar) -> tuple[bool, str | None]:
    """Whether a remedial lesson can honestly be generated from this radar."""
    if radar.results_confirmed == 0:
        return False, "No results have been confirmed yet."
    if radar.largest_misconception is None:
        return False, "No misconception was found in the confirmed results."
    return True, None


def session_exists(db: Session, session_id: int) -> bool:
    return db.get(ClassSession, session_id) is not None
