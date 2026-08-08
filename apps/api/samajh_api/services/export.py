"""CSV export for the class report and EMIS integration (PRD §2).

Two things are deliberately absent from the output:

* **Student names** -- they are not stored anywhere, so they cannot leak here.
* **Filesystem paths** -- ``evidence_crop_path`` and the ticket image paths
  identify files on the teacher's laptop. A CSV is emailed, copied onto a USB
  stick and uploaded to district systems; server paths have no business
  travelling with it. The export carries a boolean saying whether evidence
  exists, which is the only part a recipient can act on.
"""

from __future__ import annotations

import csv
import io

from sqlmodel import Session, select

from samajh_api.domain import topics
from samajh_api.domain.categories import Category, info
from samajh_api.models.entities import (
    ClassSession,
    QuestionResult,
    ResultStatus,
    SchoolClass,
    TeacherOverride,
    Ticket,
)

SETTLED = (ResultStatus.CONFIRMED, ResultStatus.OVERRIDDEN)

RESULT_COLUMNS = [
    "session_id",
    "class_name",
    "grade",
    "topic",
    "date",
    "anonymous_ticket_code",
    "seat_number",
    "question_id",
    "printed_question",
    "visible_work",
    "final_answer",
    "readability",
    "original_category",
    "current_category",
    "category_label_en",
    "category_label_ur",
    "combined_confidence",
    "rule_id",
    "status",
    "was_corrected",
    "uncertainty_reason",
    "has_evidence_crop",
]

OVERRIDE_COLUMNS = [
    "session_id",
    "anonymous_ticket_code",
    "question_id",
    "previous_category",
    "new_category",
    "note",
    "changed_at",
]


def _iso(value) -> str:
    return value.isoformat() if value else ""


def _session_rows(db: Session, session: ClassSession):
    """Join the rows needed for one session's export."""
    school_class = db.get(SchoolClass, session.class_id)
    tickets = list(db.exec(select(Ticket).where(Ticket.session_id == session.id)).all())
    by_id = {t.id: t for t in tickets}
    ticket_ids = [t.id for t in tickets if t.id is not None]

    results: list[QuestionResult] = []
    if ticket_ids:
        results = list(
            db.exec(
                select(QuestionResult)
                .where(QuestionResult.ticket_id.in_(ticket_ids))
                .order_by(QuestionResult.ticket_id, QuestionResult.question_id)
            ).all()
        )
    return school_class, by_id, results


def export_results_csv(db: Session, session: ClassSession) -> str:
    """One row per confirmed question result."""
    school_class, by_id, results = _session_rows(db, session)

    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=RESULT_COLUMNS)
    writer.writeheader()

    for result in results:
        # Only settled conclusions are exported. An unreviewed guess must not
        # travel into a district reporting system as though it were a finding.
        if result.status not in SETTLED:
            continue

        ticket = by_id.get(result.ticket_id)
        definition = topics.QUESTIONS_BY_ID.get(result.question_id)
        category = result.current_category

        writer.writerow(
            {
                "session_id": session.id,
                "class_name": school_class.name if school_class else "",
                "grade": school_class.grade if school_class else "",
                "topic": topics.TOPIC_LABEL_EN,
                "date": _iso(session.created_at),
                "anonymous_ticket_code": ticket.anonymous_ticket_code if ticket else "",
                "seat_number": (ticket.seat_number if ticket else "") or "",
                "question_id": result.question_id,
                "printed_question": (
                    definition.spec.printed_question if definition else ""
                ),
                "visible_work": result.visible_work or "",
                "final_answer": result.final_answer or "",
                "readability": result.readability,
                "original_category": result.original_category.value,
                "current_category": category.value,
                "category_label_en": info(category).label_en,
                "category_label_ur": info(category).label_ur,
                "combined_confidence": f"{result.combined_confidence:.4f}",
                "rule_id": result.rule_id or "",
                "status": result.status.value,
                "was_corrected": "yes" if result.was_corrected else "no",
                "uncertainty_reason": result.uncertainty_reason or "",
                # Deliberately a boolean, not a path.
                "has_evidence_crop": "yes" if result.evidence_crop_path else "no",
            }
        )

    return buffer.getvalue()


def export_overrides_csv(db: Session, session: ClassSession) -> str:
    """One row per teacher correction, in chronological order."""
    _, by_id, results = _session_rows(db, session)
    result_ids = [r.id for r in results if r.id is not None]
    by_result = {r.id: r for r in results}

    overrides: list[TeacherOverride] = []
    if result_ids:
        overrides = list(
            db.exec(
                select(TeacherOverride)
                .where(TeacherOverride.question_result_id.in_(result_ids))
                .order_by(TeacherOverride.created_at)
            ).all()
        )

    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=OVERRIDE_COLUMNS)
    writer.writeheader()

    for override in overrides:
        result = by_result.get(override.question_result_id)
        ticket = by_id.get(result.ticket_id) if result else None
        writer.writerow(
            {
                "session_id": session.id,
                "anonymous_ticket_code": ticket.anonymous_ticket_code if ticket else "",
                "question_id": result.question_id if result else "",
                "previous_category": override.previous_category.value,
                "new_category": override.new_category.value,
                "note": override.optional_note or "",
                "changed_at": _iso(override.created_at),
            }
        )

    return buffer.getvalue()


def export_session_csv(db: Session, session: ClassSession) -> str:
    """Both tables in one downloadable file, separated by a labelled header.

    A single file is what a teacher can actually email. The two sections are
    machine-splittable on the ``# RESULTS`` / ``# TEACHER_OVERRIDES`` markers.
    """
    results = export_results_csv(db, session)
    overrides = export_overrides_csv(db, session)
    return f"# RESULTS\n{results}\n# TEACHER_OVERRIDES\n{overrides}"


def contains_filesystem_paths(csv_text: str) -> bool:
    """Guard used by tests: no server paths may appear in an export."""
    markers = ("/Users/", "/data/", ".png", ".jpg", ".jpeg", ".webp")
    return any(marker in csv_text for marker in markers)


def category_summary(db: Session, session: ClassSession) -> dict[Category, int]:
    """Confirmed category counts, used for the report header."""
    _, _, results = _session_rows(db, session)
    summary: dict[Category, int] = {}
    for result in results:
        if result.status in SETTLED:
            summary[result.current_category] = summary.get(result.current_category, 0) + 1
    return summary
