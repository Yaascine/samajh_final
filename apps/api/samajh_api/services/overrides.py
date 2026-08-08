"""Teacher corrections.

A correction is recorded, never applied destructively. ``original_category``
keeps what the machine said; ``current_category`` becomes what the teacher
says; a ``TeacherOverride`` row records the transition. That history is what
lets anyone measure the system's real accuracy after humans have edited its
output, and it is what the PRD means by corrections "fed back as training
signal".
"""

from __future__ import annotations

from sqlmodel import Session, select

from samajh_api.domain.categories import UNRESOLVED, Category
from samajh_api.models.entities import (
    QuestionResult,
    ResultStatus,
    TeacherOverride,
    utcnow,
)


class OverrideError(ValueError):
    """The requested correction is not valid."""


def apply_override(
    db: Session,
    result: QuestionResult,
    new_category: Category,
    note: str | None = None,
) -> QuestionResult:
    """Move a result to a teacher-chosen category and log the change."""
    previous = result.current_category

    if previous is new_category and result.status is not ResultStatus.NEEDS_REVIEW:
        raise OverrideError("The result is already in that category.")

    db.add(
        TeacherOverride(
            question_result_id=result.id,
            previous_category=previous,
            new_category=new_category,
            optional_note=note,
        )
    )

    result.current_category = new_category
    # A teacher moving something *into* an unresolved category (for example
    # marking it unreadable) is a decision, but it is a decision that it
    # cannot be counted -- so it stays out of the radar's denominator.
    result.status = (
        ResultStatus.NEEDS_REVIEW
        if new_category in UNRESOLVED
        else ResultStatus.OVERRIDDEN
    )
    result.updated_at = utcnow()
    db.add(result)
    db.commit()
    db.refresh(result)
    return result


def exclude_result(
    db: Session, result: QuestionResult, note: str | None = None
) -> QuestionResult:
    """Drop an invalid result from all aggregation without deleting evidence."""
    db.add(
        TeacherOverride(
            question_result_id=result.id,
            previous_category=result.current_category,
            new_category=result.current_category,
            optional_note=note or "Excluded by teacher.",
        )
    )
    result.status = ResultStatus.EXCLUDED
    result.updated_at = utcnow()
    db.add(result)
    db.commit()
    db.refresh(result)
    return result


def override_history(db: Session, result_id: int) -> list[TeacherOverride]:
    return list(
        db.exec(
            select(TeacherOverride)
            .where(TeacherOverride.question_result_id == result_id)
            .order_by(TeacherOverride.created_at)
        ).all()
    )
