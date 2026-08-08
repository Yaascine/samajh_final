"""Request and response shapes for the HTTP layer.

Response models exist so entities are never serialised directly. A SQLModel
row carries ``original_image_path`` and ``evidence_crop_path``; those are
server filesystem locations and must not appear in an API payload. The
read models below expose a stable ``evidence_url`` instead.
"""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field

from samajh_api.domain.categories import Category


class TeacherRead(BaseModel):
    id: int
    display_name: str
    school_name: str | None = None
    preferred_language: str


class TeacherUpdate(BaseModel):
    preferred_language: str = Field(pattern="^(en|ur)$")


class ClassCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    grade: int = Field(default=5, ge=1, le=12)
    teacher_id: int | None = None


class ClassRead(BaseModel):
    id: int
    name: str
    grade: int
    teacher_id: int


class SessionCreate(BaseModel):
    class_id: int
    topic_id: str = "grade5-fractions-unlike"
    template_id: str = "grade5-fractions-unlike-v1"
    expected_ticket_count: int = Field(default=30, ge=1, le=200)
    capture_mode: str = "single"
    preferred_language: str = "en"


class SessionUpdate(BaseModel):
    expected_ticket_count: int | None = Field(default=None, ge=1, le=200)
    capture_mode: str | None = None
    preferred_language: str | None = None
    status: str | None = None


class SessionRead(BaseModel):
    id: int
    class_id: int
    class_name: str | None = None
    topic_id: str
    template_id: str
    expected_ticket_count: int
    capture_mode: str
    status: str
    preferred_language: str
    radar_confirmed: bool
    created_at: datetime
    completed_at: datetime | None = None
    archived_at: datetime | None = None


class TicketCreate(BaseModel):
    """Register a ticket. Phase 2 accepts fixture tickets with no image."""

    anonymous_ticket_code: str = Field(min_length=1, max_length=64)
    seat_number: str | None = Field(default=None, max_length=16)
    source_type: str = "fixture"
    #: Fixture keyword per question, e.g. {"q1": "component"}. Resolved to a
    #: deterministic transcription by the mock provider.
    fixtures: dict[str, str] = Field(default_factory=dict)
    quality: dict = Field(default_factory=dict)


class TicketBatchCreate(BaseModel):
    """Request a print run of blank tickets."""

    count: int = Field(default=30, ge=1, le=200)
    class_name: str | None = Field(default=None, max_length=80)
    grade: int = Field(default=5, ge=1, le=12)
    #: Pre-print seat numbers. Off by default: a blank box the teacher fills in
    #: keeps the mapping in her head rather than on a photographed page.
    include_seat_numbers: bool = False


class QuestionResultRead(BaseModel):
    id: int
    ticket_id: int
    anonymous_ticket_code: str | None = None
    seat_number: str | None = None
    question_id: str
    printed_question: str | None = None
    visible_work: str | None = None
    final_answer: str | None = None
    readability: str
    original_category: Category
    current_category: Category
    category_label_en: str
    category_label_ur: str
    provider_confidence: float
    combined_confidence: float
    uncertainty_reason: str | None = None
    rule_id: str | None = None
    status: str
    was_corrected: bool
    has_evidence: bool
    #: API route for the crop, never a filesystem path.
    evidence_url: str | None = None


class TicketRead(BaseModel):
    id: int
    anonymous_ticket_code: str
    seat_number: str | None = None
    source_type: str
    processing_status: str
    created_at: datetime
    results: list[QuestionResultRead] = Field(default_factory=list)


class OverrideCreate(BaseModel):
    new_category: Category
    note: str | None = Field(default=None, max_length=500)


class ResultPatch(BaseModel):
    """Partial update of a result, used for exclusion."""

    exclude: bool = False
    note: str | None = Field(default=None, max_length=500)


class ProcessingStatusRead(BaseModel):
    session_id: int
    total: int
    received: int
    processing: int
    processed: int
    needs_review: int
    failed: int
    excluded: int


class LessonRead(BaseModel):
    id: int
    session_id: int
    main_misconception: Category
    provider: str
    is_fallback: bool
    lesson: dict
    created_at: datetime


class ErrorRead(BaseModel):
    detail: str
