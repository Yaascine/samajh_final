"""Entity -> response-model conversion.

Kept out of the routers so every endpoint that returns a result produces
identical shapes, and so the "no filesystem paths in responses" rule is
enforced in exactly one place.
"""

from __future__ import annotations

from samajh_api.domain import topics
from samajh_api.domain.categories import info
from samajh_api.models.entities import (
    ClassSession,
    QuestionResult,
    SchoolClass,
    Ticket,
)
from samajh_api.routers.schemas import (
    ClassRead,
    QuestionResultRead,
    SessionRead,
    TicketRead,
)


def result_read(
    result: QuestionResult, ticket: Ticket | None = None
) -> QuestionResultRead:
    definition = topics.QUESTIONS_BY_ID.get(result.question_id)
    category = info(result.current_category)

    return QuestionResultRead(
        id=result.id,
        ticket_id=result.ticket_id,
        anonymous_ticket_code=ticket.anonymous_ticket_code if ticket else None,
        seat_number=ticket.seat_number if ticket else None,
        question_id=result.question_id,
        printed_question=definition.spec.printed_question if definition else None,
        visible_work=result.visible_work,
        final_answer=result.final_answer,
        readability=result.readability,
        original_category=result.original_category,
        current_category=result.current_category,
        category_label_en=category.label_en,
        category_label_ur=category.label_ur,
        provider_confidence=result.provider_confidence,
        combined_confidence=result.combined_confidence,
        uncertainty_reason=result.uncertainty_reason,
        rule_id=result.rule_id,
        status=result.status.value,
        was_corrected=result.was_corrected,
        has_evidence=bool(result.evidence_crop_path),
        # A route, not a path. The file itself is served by the evidence
        # endpoint, which resolves the id back to disk server-side.
        evidence_url=(
            f"/question-results/{result.id}/evidence"
            if result.evidence_crop_path
            else None
        ),
    )


def ticket_read(ticket: Ticket, results: list[QuestionResult]) -> TicketRead:
    return TicketRead(
        id=ticket.id,
        anonymous_ticket_code=ticket.anonymous_ticket_code,
        seat_number=ticket.seat_number,
        source_type=ticket.source_type.value,
        processing_status=ticket.processing_status.value,
        created_at=ticket.created_at,
        results=[result_read(r, ticket) for r in results],
    )


def session_read(
    session: ClassSession, school_class: SchoolClass | None = None
) -> SessionRead:
    return SessionRead(
        id=session.id,
        class_id=session.class_id,
        class_name=school_class.name if school_class else None,
        topic_id=session.topic_id,
        template_id=session.template_id,
        expected_ticket_count=session.expected_ticket_count,
        capture_mode=session.capture_mode.value,
        status=session.status.value,
        preferred_language=session.preferred_language,
        radar_confirmed=session.radar_confirmed_at is not None,
        created_at=session.created_at,
        completed_at=session.completed_at,
        archived_at=session.archived_at,
    )


def class_read(school_class: SchoolClass) -> ClassRead:
    return ClassRead(
        id=school_class.id,
        name=school_class.name,
        grade=school_class.grade,
        teacher_id=school_class.teacher_id,
    )
