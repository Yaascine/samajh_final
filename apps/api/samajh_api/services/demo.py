"""Deterministic, explicitly-labelled product demo data."""

from pathlib import Path

from PIL import Image, ImageDraw
import shutil

from sqlmodel import Session, select

from samajh_api.ai.providers import MockAIProvider
from samajh_api.core.config import Settings
from samajh_api.models.entities import (
    CaptureMode,
    ClassSession,
    SchoolClass,
    SessionStatus,
    SourceType,
    Teacher,
    Ticket,
    BatchCapture,
    GeneratedLesson,
    ProcessingEvent,
    QuestionResult,
    TeacherOverride,
)
from samajh_api.services import processing

DEMO_CLASS = "Class 5-A (Demo data)"
DEMO_TICKETS = [
    ("T-001", "correct", "correct", "correct"),
    ("T-002", "correct", "correct", "blank"),
    ("T-003", "correct", "component", "correct"),
    ("T-004", "correct", "correct", "correct"),
    ("T-005", "correct", "arithmetic", "correct"),
    ("T-006", "component", "component", "component"),
    ("T-007", "component", "component", "blank"),
    ("T-008", "component", "correct", "component"),
    ("T-009", "component", "component", "unreadable"),
    ("T-010", "badcommon", "component", "blank"),
    ("T-011", "badcommon", "badcommon", "component"),
    ("T-012", "arithmetic", "correct", "correct"),
    ("T-013", "blank", "blank", "blank"),
    ("T-014", "uncertain", "component", "unreadable"),
    ("T-015", "unreadable", "unreadable", "unreadable"),
]


def _placeholder(path: Path, label: str) -> None:
    if path.is_file():
        return
    image = Image.new("RGB", (520, 170), (246, 244, 235))
    draw = ImageDraw.Draw(image)
    draw.rectangle((2, 2, 517, 167), outline=(170, 165, 150), width=3)
    draw.text((18, 65), f"DEMO DATA - {label}\nNo student image", fill=(80, 75, 65))
    image.save(path)


async def seed_demo(
    db: Session,
    settings: Settings,
    language: str = "en",
    teacher_id: int | None = None,
) -> ClassSession:
    """Return the existing seeded session or create the same anonymous one."""
    class_query = select(SchoolClass).where(SchoolClass.name == DEMO_CLASS)
    if teacher_id is not None:
        class_query = class_query.where(SchoolClass.teacher_id == teacher_id)
    existing_class = db.exec(class_query).first()
    if existing_class is not None:
        existing = db.exec(
            select(ClassSession)
            .where(ClassSession.class_id == existing_class.id)
            .where(ClassSession.capture_mode == CaptureMode.FIXTURE)
            .order_by(ClassSession.created_at.desc())
        ).first()
        if existing is not None:
            return existing

    teacher = db.get(Teacher, teacher_id) if teacher_id is not None else db.exec(select(Teacher).where(Teacher.display_name == "Demo Teacher")).first()
    if teacher is None:
        teacher = Teacher(display_name="Demo Teacher", school_name="Demo School")
        db.add(teacher); db.commit(); db.refresh(teacher)
    school_class = existing_class or SchoolClass(teacher_id=teacher.id, name=DEMO_CLASS, grade=5)
    if school_class.id is None:
        db.add(school_class); db.commit(); db.refresh(school_class)
    session = ClassSession(
        class_id=school_class.id,
        expected_ticket_count=len(DEMO_TICKETS),
        capture_mode=CaptureMode.FIXTURE,
        status=SessionStatus.REVIEW,
        preferred_language="ur" if language == "ur" else "en",
    )
    db.add(session); db.commit(); db.refresh(session)
    evidence_dir = settings.evidence_dir / "demo"
    evidence_dir.mkdir(parents=True, exist_ok=True)
    provider = MockAIProvider()
    for index, (code, q1, q2, q3) in enumerate(DEMO_TICKETS, start=1):
        ticket = Ticket(
            session_id=session.id,
            anonymous_ticket_code=code,
            seat_number=str(index).zfill(2),
            source_type=SourceType.FIXTURE,
        )
        db.add(ticket); db.commit(); db.refresh(ticket)
        paths = {}
        for question, fixture in (("q1", q1), ("q2", q2), ("q3", q3)):
            path = evidence_dir / f"{code}-{question}-{fixture}.png"
            _placeholder(path, f"{code} {question}")
            paths[question] = str(path)
        await processing.process_ticket(
            db,
            provider,
            ticket,
            threshold=settings.samajh_confidence_threshold,
            evidence_paths=paths,
        )
    return session


def reset_demo_data(db: Session, settings: Settings) -> dict[str, int]:
    """Delete only explicitly synthetic fixture sessions and their artifacts."""
    classes = db.exec(select(SchoolClass).where(SchoolClass.name == DEMO_CLASS)).all()
    sessions: list[ClassSession] = []
    for school_class in classes:
        sessions.extend(db.exec(
            select(ClassSession)
            .where(ClassSession.class_id == school_class.id)
            .where(ClassSession.capture_mode == CaptureMode.FIXTURE)
        ).all())

    ticket_count = 0
    for class_session in sessions:
        for lesson in db.exec(select(GeneratedLesson).where(GeneratedLesson.session_id == class_session.id)).all():
            db.delete(lesson)
        for batch in db.exec(select(BatchCapture).where(BatchCapture.session_id == class_session.id)).all():
            db.delete(batch)
        tickets = db.exec(select(Ticket).where(Ticket.session_id == class_session.id)).all()
        ticket_count += len(tickets)
        for ticket in tickets:
            for result in db.exec(select(QuestionResult).where(QuestionResult.ticket_id == ticket.id)).all():
                for override in db.exec(select(TeacherOverride).where(TeacherOverride.question_result_id == result.id)).all():
                    db.delete(override)
                db.delete(result)
            for event in db.exec(select(ProcessingEvent).where(ProcessingEvent.ticket_id == ticket.id)).all():
                db.delete(event)
            db.delete(ticket)
        db.delete(class_session)
    db.commit()

    for school_class in classes:
        remaining = db.exec(select(ClassSession).where(ClassSession.class_id == school_class.id)).first()
        if remaining is None:
            db.delete(school_class)
    db.commit()
    shutil.rmtree(settings.evidence_dir / "demo", ignore_errors=True)
    return {"sessions_removed": len(sessions), "tickets_removed": ticket_count}
