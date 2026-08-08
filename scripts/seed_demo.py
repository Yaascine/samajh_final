"""Seed a reproducible demo session.

Fifteen tickets, each with three question results, covering the distribution a
real Grade 5 class produces: mostly a dominant misconception, a healthy group
who understand it, and a tail the system honestly cannot read.

Every seeded result carries an anonymous ticket code, an evidence path, an
original and a current category, a combined confidence and a review status --
so the evidence browser, the review queue and the CSV export all have real
data to work with.

Deterministic: no randomness, so the demo is identical every run and can be
rehearsed. Run with::

    ./.venv/bin/python scripts/seed_demo.py --reset
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "apps" / "api"))

from sqlmodel import Session, select  # noqa: E402

from samajh_api.ai.providers import MockAIProvider  # noqa: E402
from samajh_api.core.config import get_settings  # noqa: E402
from samajh_api.core.db import create_all, get_engine  # noqa: E402
from samajh_api.domain.categories import Category  # noqa: E402
from samajh_api.models.entities import (  # noqa: E402
    CaptureMode,
    ClassSession,
    QuestionResult,
    SchoolClass,
    SessionStatus,
    SourceType,
    Teacher,
    Ticket,
)
from samajh_api.services import overrides, processing, radar  # noqa: E402

# (ticket code, seat, q1 fixture, q2 fixture, q3 fixture)
#
# The q1 fixture drives the headline distribution:
#   5 correct, 4 component-addition, 2 bad common denominator,
#   1 arithmetic slip, 1 blank, 2 unreadable.
# T-014 is deliberately "uncertain": legible but low confidence, so it lands
# in the review queue and gives the teacher something to correct on stage.
DEMO_TICKETS: list[tuple[str, str, str, str, str]] = [
    ("T-001", "01", "correct", "correct", "correct"),
    ("T-002", "02", "correct", "correct", "blank"),
    ("T-003", "03", "correct", "component", "correct"),
    ("T-004", "04", "correct", "correct", "correct"),
    ("T-005", "05", "correct", "arithmetic", "correct"),
    ("T-006", "06", "component", "component", "component"),
    ("T-007", "07", "component", "component", "blank"),
    ("T-008", "08", "component", "correct", "component"),
    ("T-009", "09", "component", "component", "unreadable"),
    ("T-010", "10", "badcommon", "component", "blank"),
    ("T-011", "11", "badcommon", "badcommon", "component"),
    ("T-012", "12", "arithmetic", "correct", "correct"),
    ("T-013", "13", "blank", "blank", "blank"),
    ("T-014", "14", "uncertain", "component", "unreadable"),
    ("T-015", "15", "unreadable", "unreadable", "unreadable"),
]

DEMO_CLASS_NAME = "Class 5-A (Demo)"


def _evidence_dir() -> Path:
    return get_settings().evidence_dir / "demo"


def _write_placeholder(path: Path, label: str) -> None:
    """Create a small placeholder crop so evidence links resolve.

    The live upload pipeline uses photographed crops; see docs/TESTING.md for
    how to swap them. A placeholder is used rather than fabricated handwriting
    because inventing student work would make the demo dishonest.
    """
    from PIL import Image, ImageDraw

    image = Image.new("RGB", (420, 120), (245, 245, 240))
    draw = ImageDraw.Draw(image)
    draw.rectangle([(2, 2), (417, 117)], outline=(190, 190, 185), width=2)
    draw.text((14, 50), f"DEMO EVIDENCE PLACEHOLDER - {label}", fill=(120, 120, 115))
    image.save(path)


def reset(db: Session) -> None:
    """Delete previous demo data so the seed is idempotent."""
    class_ids = [
        c.id
        for c in db.exec(
            select(SchoolClass).where(SchoolClass.name == DEMO_CLASS_NAME)
        ).all()
    ]
    if not class_ids:
        return

    sessions = db.exec(
        select(ClassSession).where(ClassSession.class_id.in_(class_ids))
    ).all()
    for session in sessions:
        tickets = db.exec(select(Ticket).where(Ticket.session_id == session.id)).all()
        for ticket in tickets:
            for result in db.exec(
                select(QuestionResult).where(QuestionResult.ticket_id == ticket.id)
            ).all():
                db.delete(result)
            db.delete(ticket)
        db.delete(session)
    db.commit()


def _apply_demo_correction(db: Session, session_id: int) -> None:
    """Correct one machine verdict, so override history is never empty.

    The demo needs at least one result where the machine said one thing and
    the teacher said another -- that divergence is what the evidence browser
    and the overrides CSV exist to show.
    """
    ticket = db.exec(
        select(Ticket)
        .where(Ticket.session_id == session_id)
        .where(Ticket.anonymous_ticket_code == "T-003")
    ).first()
    if ticket is None:
        return

    result = db.exec(
        select(QuestionResult)
        .where(QuestionResult.ticket_id == ticket.id)
        .where(QuestionResult.question_id == "q2")
    ).first()
    if result is None:
        return

    overrides.apply_override(
        db,
        result,
        Category.CORRECT_METHOD_ARITHMETIC_ERROR,
        note="Teacher read the working on paper; the method was sound.",
    )


async def seed(db: Session, *, do_reset: bool) -> int:
    settings = get_settings()
    settings.ensure_directories()
    evidence_dir = _evidence_dir()
    evidence_dir.mkdir(parents=True, exist_ok=True)

    if do_reset:
        reset(db)

    teacher = db.exec(
        select(Teacher).where(Teacher.display_name == "Demo Teacher")
    ).first()
    if teacher is None:
        teacher = Teacher(
            display_name="Demo Teacher",
            school_name="Government Primary School (Demo)",
            preferred_language="ur",
        )
        db.add(teacher)
        db.commit()
        db.refresh(teacher)

    school_class = db.exec(
        select(SchoolClass).where(SchoolClass.name == DEMO_CLASS_NAME)
    ).first()
    if school_class is None:
        school_class = SchoolClass(teacher_id=teacher.id, name=DEMO_CLASS_NAME, grade=5)
        db.add(school_class)
        db.commit()
        db.refresh(school_class)

    session = ClassSession(
        class_id=school_class.id,
        expected_ticket_count=len(DEMO_TICKETS),
        capture_mode=CaptureMode.FIXTURE,
        status=SessionStatus.REVIEW,
        preferred_language="ur",
    )
    db.add(session)
    db.commit()
    db.refresh(session)

    provider = MockAIProvider()

    for code, seat, q1, q2, q3 in DEMO_TICKETS:
        ticket = Ticket(
            session_id=session.id,
            anonymous_ticket_code=code,
            seat_number=seat,
            source_type=SourceType.FIXTURE,
            qr_payload_json={
                "schema_version": 1,
                "template_id": "grade5-fractions-unlike-v1",
                "ticket_id": code,
            },
        )
        db.add(ticket)
        db.commit()
        db.refresh(ticket)

        evidence_paths: dict[str, str] = {}
        for question_id, keyword in (("q1", q1), ("q2", q2), ("q3", q3)):
            crop = evidence_dir / f"{code}-{question_id}-{keyword}.png"
            _write_placeholder(crop, f"{code} {question_id}")
            evidence_paths[question_id] = str(crop)

        await processing.process_ticket(
            db,
            provider,
            ticket,
            threshold=settings.samajh_confidence_threshold,
            evidence_paths=evidence_paths,
        )

    _apply_demo_correction(db, session.id)
    db.commit()
    return session.id


def summarise(db: Session, session_id: int) -> None:
    result = radar.compute_radar(db, session_id)
    print(f"\nSession {session_id} seeded.")
    print(f"  tickets:             {result.tickets_captured}")
    print(f"  question results:    {result.results_total}")
    print(f"  confirmed:           {result.results_confirmed}")
    print(f"  needs review:        {result.needs_review_count}")
    print(f"  unreadable:          {result.unreadable_count}")
    print(f"  teacher corrections: {result.teacher_correction_count}")
    print(f"  correct:             {result.correct_percentage:.0%}")
    print("\n  Confirmed distribution:")
    for item in result.slices:
        flag = "misconception" if item.is_misconception else ""
        print(
            f"    {item.category.value:38s} {item.count:3d}  {item.share:6.1%} {flag}"
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--reset", action="store_true", help="Delete existing demo data first."
    )
    args = parser.parse_args()

    create_all()
    with Session(get_engine()) as db:
        session_id = asyncio.run(seed(db, do_reset=args.reset))
        summarise(db, session_id)


if __name__ == "__main__":
    main()
