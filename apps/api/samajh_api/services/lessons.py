"""Remedial lesson generation.

Two guards sit in front of the model:

1. A lesson is only generated from a radar with confirmed results and an
   identified misconception. Generating a reteach plan from unreviewed
   guesses would waste the teacher's five minutes on a phantom problem.
2. If the model fails or returns something that does not validate, the
   deterministic Urdu plan is returned instead -- flagged ``is_fallback`` so
   the UI can say so. It is never presented as model output.
"""

from __future__ import annotations

from sqlmodel import Session, select

from samajh_api.ai.base import AIProvider, LessonContext, RemedialLesson
from samajh_api.ai.fallback_lesson import fallback_lesson
from samajh_api.ai.ollama_provider import ProviderError
from samajh_api.domain import topics
from samajh_api.domain.categories import Category, info
from samajh_api.models.entities import (
    ClassSession,
    GeneratedLesson,
    QuestionResult,
    ResultStatus,
    SessionStatus,
    Ticket,
    utcnow,
)
from samajh_api.services.radar import SessionRadar, lesson_ready

#: A generated plan whose sections stray far from five minutes is not usable
#: in the slot it was designed for, so it is rejected in favour of the
#: hand-written plan.
MIN_DURATION_SECONDS = 180
MAX_DURATION_SECONDS = 480


class LessonNotReady(ValueError):
    """The radar cannot support a lesson yet."""


def _example_work(db: Session, session_id: int, category: Category) -> list[str]:
    """Real transcriptions of this misconception, for grounding the plan."""
    ticket_ids = [
        t.id
        for t in db.exec(select(Ticket).where(Ticket.session_id == session_id)).all()
        if t.id is not None
    ]
    if not ticket_ids:
        return []

    results = db.exec(
        select(QuestionResult)
        .where(QuestionResult.ticket_id.in_(ticket_ids))
        .where(QuestionResult.current_category == category)
        .where(
            QuestionResult.status.in_(
                [ResultStatus.CONFIRMED, ResultStatus.OVERRIDDEN]
            )
        )
    ).all()

    seen: list[str] = []
    for result in results:
        work = result.visible_work or result.final_answer
        if work and work not in seen:
            seen.append(work)
        if len(seen) >= 5:
            break
    return seen


def build_context(
    db: Session,
    session_id: int,
    radar: SessionRadar,
    language: str = "ur",
) -> LessonContext:
    """Assemble what the generator needs, including real student work."""
    if radar.largest_misconception is None:
        raise LessonNotReady("No misconception was found in the confirmed results.")

    category = radar.largest_misconception
    secondary = [
        info(s.category).label_en
        for s in radar.slices
        if s.is_misconception and s.category is not category
    ]

    return LessonContext(
        topic=topics.TOPIC_LABEL_EN,
        main_misconception=category.value,
        main_misconception_label_en=info(category).label_en,
        main_misconception_share=radar.largest_misconception_share,
        total_students=radar.results_confirmed,
        example_student_work=_example_work(db, session_id, category),
        secondary_misconceptions=secondary[:3],
        language="ur" if language == "ur" else "en",
    )


def _is_usable(lesson: RemedialLesson) -> bool:
    """Reject a plan that is structurally unusable in a five-minute slot."""
    if not lesson.sections:
        return False
    total = lesson.total_duration_seconds
    if not 240 <= total <= 360:
        return False
    return bool(lesson.teacher_explanation_urdu and lesson.final_check_question)


async def generate_lesson(
    db: Session,
    provider: AIProvider,
    session: ClassSession,
    radar: SessionRadar,
) -> GeneratedLesson:
    """Produce and persist a lesson, falling back deterministically on failure."""
    ready, reason = lesson_ready(radar)
    if not ready:
        raise LessonNotReady(reason or "The radar is not ready for a lesson.")

    context = build_context(db, session.id, radar, session.preferred_language)

    try:
        lesson = await provider.generate_remedial_lesson(context)
        if not _is_usable(lesson):
            lesson = fallback_lesson(context)
        else:
            # A non-model provider returning a plan is by definition a
            # prepared one, however well-formed it looks.
            lesson.is_fallback = lesson.is_fallback or not getattr(
                provider, "real_ai", False
            )
    except ProviderError:
        lesson = fallback_lesson(context)

    record = GeneratedLesson(
        session_id=session.id,
        main_misconception=Category(context.main_misconception),
        provider=getattr(provider, "name", "unknown"),
        is_fallback=lesson.is_fallback,
        lesson_json=lesson.model_dump(mode="json"),
    )
    db.add(record)

    session.radar_confirmed_at = session.radar_confirmed_at or utcnow()
    db.add(session)
    db.commit()
    db.refresh(record)
    return record


def latest_lesson(db: Session, session_id: int) -> GeneratedLesson | None:
    return db.exec(
        select(GeneratedLesson)
        .where(GeneratedLesson.session_id == session_id)
        .order_by(GeneratedLesson.created_at.desc())
    ).first()


def confirm_radar(db: Session, session: ClassSession) -> ClassSession:
    """Record that the teacher has reviewed and accepted the radar."""
    session.radar_confirmed_at = utcnow()
    if session.status is not SessionStatus.COMPLETED:
        session.status = SessionStatus.REVIEW
    db.add(session)
    db.commit()
    db.refresh(session)
    return session


def excluded_count(db: Session, session_id: int) -> int:
    ticket_ids = [
        t.id
        for t in db.exec(select(Ticket).where(Ticket.session_id == session_id)).all()
        if t.id is not None
    ]
    if not ticket_ids:
        return 0
    return len(
        db.exec(
            select(QuestionResult)
            .where(QuestionResult.ticket_id.in_(ticket_ids))
            .where(QuestionResult.status == ResultStatus.EXCLUDED)
        ).all()
    )
