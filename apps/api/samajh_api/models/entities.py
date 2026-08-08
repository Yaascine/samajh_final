"""SQLModel entities.

Two constraints shaped this schema:

**No student names, anywhere.** There is no name column to forget to redact.
A student is an anonymous ticket code plus, optionally, a seat number the
teacher can use to hand the paper back. That is the whole identity model.

**Every conclusion keeps its evidence and its history.** ``QuestionResult``
stores both ``original_category`` (what the system decided) and
``current_category`` (what stands now), so a teacher's correction never erases
what the machine originally claimed. ``TeacherOverride`` records each change.
"""

# NOTE: deliberately no `from __future__ import annotations` here.
# SQLModel resolves Relationship targets by inspecting evaluated annotations;
# under postponed evaluation `list["SchoolClass"]` stays an unresolved string
# and mapper configuration fails. PEP 604 unions (`int | None`) work natively
# on Python 3.11 without the future import, so nothing is lost.

from datetime import datetime, timezone
from enum import Enum
from typing import Any

from sqlalchemy import JSON, Column, Index, UniqueConstraint
from sqlmodel import Field, Relationship, SQLModel

from samajh_api.domain.categories import Category


def utcnow() -> datetime:
    """Timezone-aware UTC timestamp.

    Naive `datetime.utcnow()` silently produces values that compare wrongly
    against aware ones, which matters for the 30-day retention sweep.
    """
    return datetime.now(timezone.utc)


class CaptureMode(str, Enum):
    SINGLE = "single"
    BATCH = "batch"
    UPLOAD = "upload"
    FIXTURE = "fixture"


class SessionStatus(str, Enum):
    SCANNING = "scanning"
    PROCESSING = "processing"
    REVIEW = "review"
    COMPLETED = "completed"


class ProcessingStatus(str, Enum):
    """Server-side lifecycle of one ticket. Mirrors the browser queue states."""

    RECEIVED = "received"
    PROCESSING = "processing"
    PROCESSED = "processed"
    NEEDS_REVIEW = "needs_review"
    FAILED = "failed"
    EXCLUDED = "excluded"


class ResultStatus(str, Enum):
    CONFIRMED = "confirmed"
    NEEDS_REVIEW = "needs_review"
    OVERRIDDEN = "overridden"
    EXCLUDED = "excluded"


class SourceType(str, Enum):
    SINGLE_CAPTURE = "single_capture"
    BATCH_CROP = "batch_crop"
    FILE_UPLOAD = "file_upload"
    FIXTURE = "fixture"


class AccountRole(str, Enum):
    TEACHER = "teacher"
    ADMIN = "admin"


class Teacher(SQLModel, table=True):
    __tablename__ = "teacher"

    id: int | None = Field(default=None, primary_key=True)
    display_name: str
    school_name: str | None = None
    preferred_language: str = Field(default="en")
    created_at: datetime = Field(default_factory=utcnow)

    classes: list["SchoolClass"] = Relationship(back_populates="teacher")


class UserAccount(SQLModel, table=True):
    """A local operator account. Passwords are stored only as Argon2 hashes."""

    __tablename__ = "user_account"
    __table_args__ = (UniqueConstraint("username", name="uq_user_account_username"),)

    id: int | None = Field(default=None, primary_key=True)
    username: str = Field(index=True)
    password_hash: str
    role: AccountRole = Field(default=AccountRole.TEACHER, index=True)
    teacher_id: int | None = Field(default=None, foreign_key="teacher.id", index=True)
    is_active: bool = Field(default=True, index=True)
    must_change_password: bool = Field(default=False)
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    last_login_at: datetime | None = Field(default=None)


class LoginSession(SQLModel, table=True):
    """Opaque browser session. Only a SHA-256 token digest reaches SQLite."""

    __tablename__ = "login_session"
    __table_args__ = (UniqueConstraint("token_hash", name="uq_login_session_token_hash"),)

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user_account.id", index=True)
    token_hash: str = Field(index=True)
    created_at: datetime = Field(default_factory=utcnow)
    expires_at: datetime = Field(index=True)
    last_seen_at: datetime = Field(default_factory=utcnow)


class AuditEvent(SQLModel, table=True):
    """Security and account-change trail without credentials or session tokens."""

    __tablename__ = "audit_event"

    id: int | None = Field(default=None, primary_key=True)
    actor_user_id: int | None = Field(default=None, foreign_key="user_account.id", index=True)
    event_type: str = Field(index=True)
    target_type: str | None = Field(default=None)
    target_id: str | None = Field(default=None)
    detail_json: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON))
    ip_address: str | None = Field(default=None)
    created_at: datetime = Field(default_factory=utcnow, index=True)


class SystemSetting(SQLModel, table=True):
    """Small persisted runtime control surface for the local administrator."""

    __tablename__ = "system_setting"

    key: str = Field(primary_key=True)
    value: str
    updated_by_user_id: int | None = Field(default=None, foreign_key="user_account.id")
    updated_at: datetime = Field(default_factory=utcnow)


class SchoolClass(SQLModel, table=True):
    """Named ``SchoolClass`` because ``class`` is a Python keyword."""

    __tablename__ = "school_class"

    id: int | None = Field(default=None, primary_key=True)
    teacher_id: int = Field(foreign_key="teacher.id", index=True)
    name: str
    grade: int = Field(default=5)
    created_at: datetime = Field(default_factory=utcnow)

    teacher: Teacher | None = Relationship(back_populates="classes")
    sessions: list["ClassSession"] = Relationship(back_populates="school_class")


class ClassSession(SQLModel, table=True):
    """One exit-ticket round for one class on one topic."""

    __tablename__ = "class_session"

    id: int | None = Field(default=None, primary_key=True)
    class_id: int = Field(foreign_key="school_class.id", index=True)
    topic_id: str = Field(default="grade5-fractions-unlike")
    template_id: str = Field(default="grade5-fractions-unlike-v1")
    expected_ticket_count: int = Field(default=30)
    capture_mode: CaptureMode = Field(default=CaptureMode.SINGLE)
    status: SessionStatus = Field(default=SessionStatus.SCANNING)
    preferred_language: str = Field(default="en")
    # Set when the teacher confirms the radar; gates lesson generation so a
    # plan is never produced from unreviewed conclusions.
    radar_confirmed_at: datetime | None = Field(default=None)
    created_at: datetime = Field(default_factory=utcnow)
    completed_at: datetime | None = Field(default=None)
    archived_at: datetime | None = Field(default=None, index=True)

    school_class: SchoolClass | None = Relationship(back_populates="sessions")
    tickets: list["Ticket"] = Relationship(back_populates="session")


class BatchCapture(SQLModel, table=True):
    """One photograph containing 2-5 tickets, preserved unmodified."""

    __tablename__ = "batch_capture"

    id: int | None = Field(default=None, primary_key=True)
    session_id: int = Field(foreign_key="class_session.id", index=True)
    source_image_path: str
    detected_ticket_count: int = Field(default=0)
    quality_metadata_json: dict[str, Any] = Field(
        default_factory=dict, sa_column=Column(JSON)
    )
    created_at: datetime = Field(default_factory=utcnow)


class Ticket(SQLModel, table=True):
    """One student's exit ticket. Carries no identifying information."""

    __tablename__ = "ticket"
    __table_args__ = (
        # The same physical ticket must not enter a session twice. Enforced in
        # the database rather than only in the browser, because the offline
        # queue can replay an upload after a reconnect.
        UniqueConstraint(
            "session_id", "anonymous_ticket_code", name="uq_ticket_session_code"
        ),
        UniqueConstraint("client_capture_id", name="uq_ticket_client_capture_id"),
        Index("ix_ticket_session_status", "session_id", "processing_status"),
    )

    id: int | None = Field(default=None, primary_key=True)
    session_id: int = Field(foreign_key="class_session.id", index=True)
    batch_capture_id: int | None = Field(default=None, foreign_key="batch_capture.id")
    client_capture_id: str | None = Field(default=None, index=True)
    anonymous_ticket_code: str = Field(index=True)
    seat_number: str | None = Field(default=None)
    qr_payload_json: dict[str, Any] = Field(
        default_factory=dict, sa_column=Column(JSON)
    )
    source_type: SourceType = Field(default=SourceType.SINGLE_CAPTURE)
    processing_status: ProcessingStatus = Field(default=ProcessingStatus.RECEIVED)
    original_image_path: str | None = Field(default=None)
    corrected_image_path: str | None = Field(default=None)
    # Perceptual hash for duplicate detection when the QR code is unreadable.
    perceptual_hash: str | None = Field(default=None, index=True)
    quality_metadata_json: dict[str, Any] = Field(
        default_factory=dict, sa_column=Column(JSON)
    )
    created_at: datetime = Field(default_factory=utcnow)

    session: ClassSession | None = Relationship(back_populates="tickets")
    results: list["QuestionResult"] = Relationship(back_populates="ticket")


class QuestionResult(SQLModel, table=True):
    """The conclusion for one question on one ticket, plus its evidence."""

    __tablename__ = "question_result"
    __table_args__ = (
        UniqueConstraint("ticket_id", "question_id", name="uq_result_ticket_question"),
    )

    id: int | None = Field(default=None, primary_key=True)
    ticket_id: int = Field(foreign_key="ticket.id", index=True)
    question_id: str = Field(index=True)
    evidence_crop_path: str | None = Field(default=None)

    visible_work: str | None = Field(default=None)
    final_answer: str | None = Field(default=None)
    normalized_steps_json: list[str] = Field(
        default_factory=list, sa_column=Column(JSON)
    )
    readability: str = Field(default="unreadable")

    # What the system concluded, preserved forever. A teacher correction
    # updates `current_category` and leaves this untouched, so the accuracy of
    # the system can still be measured after humans have edited its output.
    original_category: Category = Field(default=Category.NEEDS_TEACHER_REVIEW)
    current_category: Category = Field(default=Category.NEEDS_TEACHER_REVIEW)

    provider_confidence: float = Field(default=0.0)
    combined_confidence: float = Field(default=0.0)
    uncertainty_reason: str | None = Field(default=None)
    rule_id: str | None = Field(default=None)
    status: ResultStatus = Field(default=ResultStatus.NEEDS_REVIEW)

    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)

    ticket: Ticket | None = Relationship(back_populates="results")
    overrides: list["TeacherOverride"] = Relationship(back_populates="result")

    @property
    def was_corrected(self) -> bool:
        return self.current_category is not self.original_category


class TeacherOverride(SQLModel, table=True):
    """An audit record of one teacher correction.

    Kept as history rather than a mutation both for the audit trail and to
    satisfy the PRD's "corrections logged and fed back as training signal".
    """

    __tablename__ = "teacher_override"

    id: int | None = Field(default=None, primary_key=True)
    question_result_id: int = Field(foreign_key="question_result.id", index=True)
    previous_category: Category
    new_category: Category
    optional_note: str | None = Field(default=None)
    created_at: datetime = Field(default_factory=utcnow)

    result: QuestionResult | None = Relationship(back_populates="overrides")


class GeneratedLesson(SQLModel, table=True):
    __tablename__ = "generated_lesson"

    id: int | None = Field(default=None, primary_key=True)
    session_id: int = Field(foreign_key="class_session.id", index=True)
    main_misconception: Category
    provider: str
    # True when produced by the deterministic template rather than a model.
    # Surfaced in the UI; a fallback plan is never shown as AI-generated.
    is_fallback: bool = Field(default=False)
    lesson_json: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON))
    created_at: datetime = Field(default_factory=utcnow)


class ProcessingEvent(SQLModel, table=True):
    """Append-only trace of what happened to a ticket, for debugging and audit."""

    __tablename__ = "processing_event"

    id: int | None = Field(default=None, primary_key=True)
    ticket_id: int | None = Field(default=None, foreign_key="ticket.id", index=True)
    stage: str
    status: str
    message: str | None = Field(default=None)
    metadata_json: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON))
    created_at: datetime = Field(default_factory=utcnow)
