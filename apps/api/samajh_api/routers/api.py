"""HTTP routes.

Every handler here does the same three things and nothing else: validate the
path/body, call a service, serialise the result. Classification rules,
confidence blending, aggregation, override bookkeeping, lesson fallback and
CSV shaping all live under ``samajh_api.services`` and are unit-tested without
an HTTP client.
"""

from __future__ import annotations

import shutil
import socket
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from fastapi.responses import FileResponse
from sqlmodel import Session, select

from samajh_api.ai.base import AIProvider
from samajh_api.ai.factory import get_provider
from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.domain import templates, topics
from samajh_api.domain.categories import CATEGORIES, Category
from samajh_api.models.entities import (
    AccountRole,
    ClassSession,
    GeneratedLesson,
    ProcessingStatus,
    QuestionResult,
    SchoolClass,
    SessionStatus,
    SourceType,
    Teacher,
    Ticket,
    UserAccount,
    utcnow,
)
from samajh_api.routers import serializers
from samajh_api.routers.schemas import (
    ClassCreate,
    ClassRead,
    LessonRead,
    OverrideCreate,
    ProcessingStatusRead,
    QuestionResultRead,
    ResultPatch,
    SessionCreate,
    SessionRead,
    SessionUpdate,
    TeacherRead,
    TeacherUpdate,
    TicketBatchCreate,
    TicketCreate,
    TicketRead,
)
from samajh_api.services import (
    auth,
    demo,
    export,
    lessons,
    overrides,
    printing,
    processing,
    radar,
    tickets_batch,
    uploads,
)

router = APIRouter()

DEMO_TEACHER_NAME = "Demo Teacher"


# --- health -------------------------------------------------------------


@router.get("/health", tags=["health"])
def health() -> dict:
    return {"status": "ok", "service": "samajh-api"}


@router.get("/health/ai", tags=["health"])
async def health_ai(provider: AIProvider = Depends(get_provider)) -> dict:
    """Report provider state honestly, including when it is unavailable."""
    result = await provider.health_check()
    return result.model_dump(mode="json")


@router.get("/health/storage", tags=["health"])
def health_storage(settings: Settings = Depends(get_settings)) -> dict:
    settings.ensure_directories()
    usage = shutil.disk_usage(settings.samajh_data_dir)
    probe = settings.samajh_data_dir / ".write-probe"
    writable = True
    try:
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
    except OSError:
        writable = False
    return {
        "status": "ok" if writable else "error",
        "writable": writable,
        "free_bytes": usage.free,
        "retention_days": settings.samajh_image_retention_days,
    }


# --- reference data -----------------------------------------------------


def _private_lan_ip() -> str:
    """Best-effort primary LAN address without sending network traffic."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 9))
            return str(probe.getsockname()[0])
    except OSError:
        return "127.0.0.1"


def _scanner_access(settings: Settings, session_id: int) -> dict:
    base = settings.samajh_scanner_base_url.rstrip("/")
    if not base:
        base = f"http://{_private_lan_ip()}:{settings.samajh_web_port}"
    url = f"{base}/scan?{urlencode({'session': session_id, 'mode': 'single'})}"
    secure = base.startswith("https://") or base.startswith("http://localhost") or base.startswith("http://127.0.0.1")
    return {
        "url": url,
        "secure": secure,
        "camera_ready": secure,
        "connection": "trusted_https" if base.startswith("https://") else "local_lan",
        "warning": None if secure else "Live camera access requires trusted HTTPS. Photo upload remains available on this local link.",
    }


def _authorize_scanner_session(
    db: Session, session_id: int, user: UserAccount
) -> ClassSession:
    class_session = _get_session_or_404(db, session_id)
    if user.role == AccountRole.TEACHER:
        school_class = db.get(SchoolClass, class_session.class_id)
        if school_class is None or school_class.teacher_id != user.teacher_id:
            raise HTTPException(status_code=404, detail="Resource not found.")
    return class_session


@router.get("/scanner/access", tags=["scanner"])
def scanner_access(
    session_id: int,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
    user: UserAccount = Depends(auth.current_user),
) -> dict:
    _authorize_scanner_session(db, session_id, user)
    return _scanner_access(settings, session_id)


@router.get("/scanner/qr", tags=["scanner"])
def scanner_qr(
    session_id: int,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
    user: UserAccount = Depends(auth.current_user),
) -> Response:
    _authorize_scanner_session(db, session_id, user)
    content = printing.qr_png(_scanner_access(settings, session_id)["url"])
    return Response(content=content, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.get("/categories", tags=["reference"])
def list_categories() -> list[dict]:
    return [item.model_dump(mode="json") for item in CATEGORIES.values()]


@router.get("/templates", tags=["reference"])
def list_templates() -> list[dict]:
    return [
        {
            "template_id": topics.TEMPLATE_ID,
            "topic_id": topics.TOPIC_ID,
            "label_en": topics.TOPIC_LABEL_EN,
            "label_ur": topics.TOPIC_LABEL_UR,
            "questions": [
                {
                    "question_id": q.question_id,
                    "printed_question": q.spec.printed_question,
                    "region_id": q.evidence_region_id,
                    "region_ids": list(q.evidence_region_ids),
                    "region_type": q.region_type,
                }
                for q in topics.QUESTIONS
            ],
        }
    ]


def _get_template_or_404(template_id: str) -> templates.TicketTemplate:
    try:
        return templates.get_template(template_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Unknown template.") from exc


@router.get("/templates/{template_id}", tags=["reference"])
def get_template_detail(template_id: str) -> dict:
    """The full definition, including the crop regions the scanner needs."""
    return _get_template_or_404(template_id).model_dump(mode="json")


@router.post(
    "/templates/{template_id}/ticket-batch",
    status_code=status.HTTP_201_CREATED,
    tags=["printing"],
)
def create_ticket_batch(
    template_id: str, payload: TicketBatchCreate
) -> dict:
    """Generate anonymous ticket codes and their QR payloads."""
    _get_template_or_404(template_id)
    try:
        batch = tickets_batch.generate_batch(
            template_id,
            payload.count,
            class_name=payload.class_name,
            grade=payload.grade,
            include_seat_numbers=payload.include_seat_numbers,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return batch.model_dump(mode="json") | {"sheet_count": batch.sheet_count}


@router.get("/templates/{template_id}/print", tags=["printing"])
def print_tickets(
    template_id: str,
    count: int = 30,
    class_name: str | None = None,
    grade: int = 5,
    seat_numbers: bool = False,
) -> Response:
    """Printable HTML: two A5 tickets per A4 landscape sheet.

    Rendered server-side from the same template definition the crop pipeline
    uses, so the printed boxes and the evidence rectangles cannot drift apart.
    """
    template = _get_template_or_404(template_id)
    try:
        batch = tickets_batch.generate_batch(
            template_id,
            count,
            class_name=class_name,
            grade=grade,
            include_seat_numbers=seat_numbers,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    return Response(
        content=printing.render_batch(template, batch),
        media_type="text/html; charset=utf-8",
    )


# --- teachers and classes -----------------------------------------------


def _demo_teacher(db: Session) -> Teacher:
    teacher = db.exec(
        select(Teacher).where(Teacher.display_name == DEMO_TEACHER_NAME)
    ).first()
    if teacher is None:
        teacher = Teacher(display_name=DEMO_TEACHER_NAME, school_name="Demo School")
        db.add(teacher)
        db.commit()
        db.refresh(teacher)
    return teacher


@router.post("/teachers/demo", response_model=TeacherRead, tags=["teachers"])
def demo_teacher(db: Session = Depends(get_session)) -> TeacherRead:
    """Idempotently return the demo teacher, creating it on first call."""
    teacher = _demo_teacher(db)
    return TeacherRead(
        id=teacher.id,
        display_name=teacher.display_name,
        school_name=teacher.school_name,
        preferred_language=teacher.preferred_language,
    )


@router.post("/demo/seed", response_model=SessionRead, tags=["demo"])
async def seed_demo_mode(
    preferred_language: str = "en",
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
    user: UserAccount = Depends(auth.current_user),
) -> SessionRead:
    session = await demo.seed_demo(db, settings, preferred_language, user.teacher_id)
    return serializers.session_read(session, db.get(SchoolClass, session.class_id))


@router.patch("/teachers/{teacher_id}", response_model=TeacherRead, tags=["teachers"])
def update_teacher(
    teacher_id: int,
    payload: TeacherUpdate,
    db: Session = Depends(get_session),
) -> TeacherRead:
    teacher = db.get(Teacher, teacher_id)
    if teacher is None:
        raise HTTPException(status_code=404, detail="Teacher not found.")
    teacher.preferred_language = payload.preferred_language
    db.add(teacher)
    db.commit()
    db.refresh(teacher)
    return TeacherRead(
        id=teacher.id,
        display_name=teacher.display_name,
        school_name=teacher.school_name,
        preferred_language=teacher.preferred_language,
    )


@router.get("/classes", response_model=list[ClassRead], tags=["classes"])
def list_classes(
    db: Session = Depends(get_session),
    user: UserAccount = Depends(auth.current_user),
) -> list[ClassRead]:
    query = select(SchoolClass)
    if user.role == AccountRole.TEACHER:
        query = query.where(SchoolClass.teacher_id == user.teacher_id)
    return [serializers.class_read(c) for c in db.exec(query).all()]


@router.post(
    "/classes",
    response_model=ClassRead,
    status_code=status.HTTP_201_CREATED,
    tags=["classes"],
)
def create_class(
    payload: ClassCreate,
    db: Session = Depends(get_session),
    user: UserAccount = Depends(auth.current_user),
) -> ClassRead:
    if user.role == AccountRole.TEACHER:
        teacher_id = user.teacher_id
        if teacher_id is None:
            raise HTTPException(status_code=403, detail="Teacher profile required.")
    elif payload.teacher_id is None:
        teacher_id = _demo_teacher(db).id
    elif db.get(Teacher, payload.teacher_id) is None:
        raise HTTPException(status_code=404, detail="Teacher not found.")
    else:
        teacher_id = payload.teacher_id

    school_class = SchoolClass(
        teacher_id=teacher_id, name=payload.name, grade=payload.grade
    )
    db.add(school_class)
    db.commit()
    db.refresh(school_class)
    return serializers.class_read(school_class)


# --- sessions -----------------------------------------------------------


def _get_session_or_404(db: Session, session_id: int) -> ClassSession:
    session = db.get(ClassSession, session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    return session


@router.post(
    "/sessions",
    response_model=SessionRead,
    status_code=status.HTTP_201_CREATED,
    tags=["sessions"],
)
def create_session(
    payload: SessionCreate,
    db: Session = Depends(get_session),
    user: UserAccount = Depends(auth.current_user),
) -> SessionRead:
    school_class = db.get(SchoolClass, payload.class_id)
    if school_class is None:
        raise HTTPException(status_code=404, detail="Class not found.")
    if user.role == AccountRole.TEACHER and school_class.teacher_id != user.teacher_id:
        raise HTTPException(status_code=404, detail="Class not found.")

    session = ClassSession(
        class_id=payload.class_id,
        topic_id=payload.topic_id,
        template_id=payload.template_id,
        expected_ticket_count=payload.expected_ticket_count,
        capture_mode=payload.capture_mode,
        preferred_language=payload.preferred_language,
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return serializers.session_read(session, school_class)


@router.get("/sessions", response_model=list[SessionRead], tags=["sessions"])
def list_sessions(
    include_archived: bool = False,
    db: Session = Depends(get_session),
    user: UserAccount = Depends(auth.current_user),
) -> list[SessionRead]:
    query = select(ClassSession).join(SchoolClass)
    if user.role == AccountRole.TEACHER:
        query = query.where(SchoolClass.teacher_id == user.teacher_id)
    if not include_archived:
        query = query.where(ClassSession.archived_at.is_(None))
    sessions = db.exec(query.order_by(ClassSession.created_at.desc())).all()
    return [
        serializers.session_read(s, db.get(SchoolClass, s.class_id)) for s in sessions
    ]


@router.get("/sessions/{session_id}", response_model=SessionRead, tags=["sessions"])
def get_session_detail(
    session_id: int, db: Session = Depends(get_session)
) -> SessionRead:
    session = _get_session_or_404(db, session_id)
    return serializers.session_read(session, db.get(SchoolClass, session.class_id))


@router.patch("/sessions/{session_id}", response_model=SessionRead, tags=["sessions"])
def update_session(
    session_id: int, payload: SessionUpdate, db: Session = Depends(get_session)
) -> SessionRead:
    session = _get_session_or_404(db, session_id)
    for field, value in payload.model_dump(exclude_none=True).items():
        setattr(session, field, value)
    db.add(session)
    db.commit()
    db.refresh(session)
    return serializers.session_read(session, db.get(SchoolClass, session.class_id))


@router.post(
    "/sessions/{session_id}/complete", response_model=SessionRead, tags=["sessions"]
)
def complete_session(session_id: int, db: Session = Depends(get_session)) -> SessionRead:
    session = _get_session_or_404(db, session_id)
    session.status = SessionStatus.COMPLETED
    session.completed_at = utcnow()
    db.add(session)
    db.commit()
    db.refresh(session)
    return serializers.session_read(session, db.get(SchoolClass, session.class_id))


@router.post(
    "/sessions/{session_id}/archive", response_model=SessionRead, tags=["sessions"]
)
def archive_session(session_id: int, db: Session = Depends(get_session)) -> SessionRead:
    session = _get_session_or_404(db, session_id)
    session.archived_at = utcnow()
    db.add(session)
    db.commit()
    db.refresh(session)
    return serializers.session_read(session, db.get(SchoolClass, session.class_id))


@router.post(
    "/sessions/{session_id}/confirm-radar",
    response_model=SessionRead,
    tags=["sessions"],
)
def confirm_radar(session_id: int, db: Session = Depends(get_session)) -> SessionRead:
    session = lessons.confirm_radar(db, _get_session_or_404(db, session_id))
    return serializers.session_read(session, db.get(SchoolClass, session.class_id))


# --- tickets ------------------------------------------------------------


@router.post(
    "/sessions/{session_id}/tickets",
    response_model=TicketRead,
    status_code=status.HTTP_201_CREATED,
    tags=["tickets"],
)
async def create_ticket(
    session_id: int,
    payload: TicketCreate,
    db: Session = Depends(get_session),
    provider: AIProvider = Depends(get_provider),
    settings: Settings = Depends(get_settings),
) -> TicketRead:
    """Register a ticket and process it immediately.

    Phase 2 accepts fixture tickets carrying a keyword per question rather than
    an image; Phase 6 replaces this with the real upload + crop pipeline.
    """
    _get_session_or_404(db, session_id)

    existing = db.exec(
        select(Ticket)
        .where(Ticket.session_id == session_id)
        .where(Ticket.anonymous_ticket_code == payload.anonymous_ticket_code)
    ).first()
    if existing is not None:
        raise HTTPException(status_code=409, detail="Already captured.")

    ticket = Ticket(
        session_id=session_id,
        anonymous_ticket_code=payload.anonymous_ticket_code,
        seat_number=payload.seat_number,
        source_type=SourceType(payload.source_type),
        quality_metadata_json=payload.quality,
    )
    db.add(ticket)
    db.commit()
    db.refresh(ticket)

    evidence_paths = {
        question_id: f"{payload.anonymous_ticket_code}-{question_id}-{keyword}.png"
        for question_id, keyword in payload.fixtures.items()
    }

    results = await processing.process_ticket(
        db,
        provider,
        ticket,
        threshold=settings.samajh_confidence_threshold,
        evidence_paths=evidence_paths,
        quality=payload.quality or None,
    )
    db.refresh(ticket)
    return serializers.ticket_read(ticket, results)


@router.post(
    "/sessions/{session_id}/tickets/upload",
    response_model=TicketRead,
    status_code=status.HTTP_201_CREATED,
    tags=["tickets"],
)
async def upload_ticket(
    session_id: int,
    image: UploadFile = File(...),
    seat_number: str | None = Form(default=None, max_length=16),
    client_capture_id: str | None = Form(default=None, max_length=128),
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> TicketRead:
    """Ingest and store one ticket; Phase 7 extraction is deliberately absent."""
    class_session = _get_session_or_404(db, session_id)
    data = await image.read(settings.samajh_max_upload_bytes + 1)
    try:
        ticket = uploads.ingest_upload(
            db,
            class_session,
            data,
            image.content_type or "",
            settings,
            seat_number=seat_number,
            client_capture_id=client_capture_id,
        )
    except uploads.UploadError as exc:
        detail: dict[str, object] = {"code": exc.code, "message": exc.safe_message}
        if exc.existing_ticket_id is not None:
            detail["existing_ticket_id"] = exc.existing_ticket_id
        raise HTTPException(
            status_code=exc.http_status,
            detail=detail,
        ) from exc
    return serializers.ticket_read(ticket, [])


@router.post(
    "/tickets/{ticket_id}/process",
    response_model=TicketRead,
    tags=["tickets"],
)
async def process_uploaded_ticket(
    ticket_id: int,
    db: Session = Depends(get_session),
    provider: AIProvider = Depends(get_provider),
    settings: Settings = Depends(get_settings),
) -> TicketRead:
    """Synchronously run Phase 7 for one Phase 6 RECEIVED ticket.

    This explicit request boundary is intentional for Phase 7. Background
    queueing and reconnect-driven retry remain Phase 8 work.
    """
    ticket = _ticket_or_404(db, ticket_id)
    try:
        results = await processing.process_received_ticket(
            db, provider, ticket, settings
        )
    except processing.TicketProcessingError as exc:
        raise HTTPException(
            status_code=exc.http_status,
            detail={"code": exc.code, "message": exc.safe_message},
        ) from exc
    db.refresh(ticket)
    return serializers.ticket_read(ticket, results)


@router.get("/tickets/{ticket_id}", response_model=TicketRead, tags=["tickets"])
def get_ticket(ticket_id: int, db: Session = Depends(get_session)) -> TicketRead:
    ticket = db.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    results = db.exec(
        select(QuestionResult).where(QuestionResult.ticket_id == ticket_id)
    ).all()
    return serializers.ticket_read(ticket, list(results))


def _ticket_or_404(db: Session, ticket_id: int) -> Ticket:
    ticket = db.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    return ticket


@router.get("/tickets/{ticket_id}/original", tags=["evidence"])
def get_original_ticket(
    ticket_id: int,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    ticket = _ticket_or_404(db, ticket_id)
    path = uploads.resolve_stored_path(ticket.original_image_path, settings.uploads_dir)
    if path is None:
        raise HTTPException(status_code=404, detail="Original image not found.")
    media_type = ticket.quality_metadata_json.get("media_type", "application/octet-stream")
    return FileResponse(path, media_type=media_type, filename=f"ticket-{ticket.id}-original{path.suffix}")


@router.get("/tickets/{ticket_id}/corrected", tags=["evidence"])
def get_corrected_ticket(
    ticket_id: int,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    ticket = _ticket_or_404(db, ticket_id)
    path = uploads.resolve_stored_path(ticket.corrected_image_path, settings.corrected_dir)
    if path is None:
        raise HTTPException(status_code=404, detail="Corrected image not found.")
    return FileResponse(path, media_type="image/png", filename=f"ticket-{ticket.id}-corrected.png")


@router.get("/tickets/{ticket_id}/evidence/{region_id}", tags=["evidence"])
def get_ticket_evidence(
    ticket_id: int,
    region_id: str,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    ticket = _ticket_or_404(db, ticket_id)
    path = uploads.evidence_path(ticket, region_id, settings)
    if path is None:
        raise HTTPException(status_code=404, detail="Evidence region not found.")
    return FileResponse(path, media_type="image/png", filename=f"ticket-{ticket.id}-{region_id}.png")


@router.delete("/tickets/{ticket_id}", status_code=204, tags=["tickets"])
def delete_ticket(ticket_id: int, db: Session = Depends(get_session)) -> Response:
    ticket = db.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    ticket.processing_status = ProcessingStatus.EXCLUDED
    db.add(ticket)
    for result in db.exec(
        select(QuestionResult).where(QuestionResult.ticket_id == ticket_id)
    ).all():
        overrides.exclude_result(db, result, "Ticket excluded by teacher.")
    db.commit()
    return Response(status_code=204)


@router.get(
    "/sessions/{session_id}/processing-status",
    response_model=ProcessingStatusRead,
    tags=["tickets"],
)
def processing_status(
    session_id: int, db: Session = Depends(get_session)
) -> ProcessingStatusRead:
    _get_session_or_404(db, session_id)
    tickets = db.exec(select(Ticket).where(Ticket.session_id == session_id)).all()
    counts = {s: 0 for s in ProcessingStatus}
    for ticket in tickets:
        counts[ticket.processing_status] += 1
    return ProcessingStatusRead(
        session_id=session_id,
        total=len(tickets),
        received=counts[ProcessingStatus.RECEIVED],
        processing=counts[ProcessingStatus.PROCESSING],
        processed=counts[ProcessingStatus.PROCESSED],
        needs_review=counts[ProcessingStatus.NEEDS_REVIEW],
        failed=counts[ProcessingStatus.FAILED],
        excluded=counts[ProcessingStatus.EXCLUDED],
    )


# --- radar and review ---------------------------------------------------


@router.get("/sessions/{session_id}/radar", tags=["radar"])
def get_radar(session_id: int, db: Session = Depends(get_session)) -> dict:
    _get_session_or_404(db, session_id)
    return radar.compute_radar(db, session_id).model_dump(mode="json")


@router.get(
    "/sessions/{session_id}/review-queue",
    response_model=list[QuestionResultRead],
    tags=["radar"],
)
def get_review_queue(
    session_id: int, db: Session = Depends(get_session)
) -> list[QuestionResultRead]:
    _get_session_or_404(db, session_id)
    queue = processing.review_queue(db, session_id)
    return [serializers.result_read(r, db.get(Ticket, r.ticket_id)) for r in queue]


@router.get(
    "/sessions/{session_id}/results",
    response_model=list[QuestionResultRead],
    tags=["radar"],
)
def get_session_results(
    session_id: int,
    category: Category | None = None,
    db: Session = Depends(get_session),
) -> list[QuestionResultRead]:
    """Evidence browser: every result, optionally filtered to one category."""
    _get_session_or_404(db, session_id)
    ticket_ids = [
        t.id for t in db.exec(select(Ticket).where(Ticket.session_id == session_id)).all()
    ]
    if not ticket_ids:
        return []

    query = select(QuestionResult).where(QuestionResult.ticket_id.in_(ticket_ids))
    if category is not None:
        query = query.where(QuestionResult.current_category == category)

    return [
        serializers.result_read(r, db.get(Ticket, r.ticket_id))
        for r in db.exec(query).all()
    ]


# --- corrections --------------------------------------------------------


def _get_result_or_404(db: Session, result_id: int) -> QuestionResult:
    result = db.get(QuestionResult, result_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Result not found.")
    return result


@router.get("/question-results/{result_id}/evidence", tags=["evidence"])
def get_result_evidence(
    result_id: int,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    result = _get_result_or_404(db, result_id)
    path = uploads.resolve_stored_path(result.evidence_crop_path, settings.evidence_dir)
    if path is None:
        raise HTTPException(status_code=404, detail="Evidence image not found.")
    return FileResponse(path, media_type="image/png", filename=f"result-{result.id}-evidence.png")


@router.post(
    "/question-results/{result_id}/override",
    response_model=QuestionResultRead,
    tags=["corrections"],
)
def override_result(
    result_id: int, payload: OverrideCreate, db: Session = Depends(get_session)
) -> QuestionResultRead:
    result = _get_result_or_404(db, result_id)
    try:
        updated = overrides.apply_override(db, result, payload.new_category, payload.note)
    except overrides.OverrideError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return serializers.result_read(updated, db.get(Ticket, updated.ticket_id))


@router.patch(
    "/question-results/{result_id}",
    response_model=QuestionResultRead,
    tags=["corrections"],
)
def patch_result(
    result_id: int, payload: ResultPatch, db: Session = Depends(get_session)
) -> QuestionResultRead:
    result = _get_result_or_404(db, result_id)
    if payload.exclude:
        result = overrides.exclude_result(db, result, payload.note)
    return serializers.result_read(result, db.get(Ticket, result.ticket_id))


@router.get("/question-results/{result_id}/history", tags=["corrections"])
def result_history(result_id: int, db: Session = Depends(get_session)) -> list[dict]:
    _get_result_or_404(db, result_id)
    return [
        {
            "previous_category": o.previous_category.value,
            "new_category": o.new_category.value,
            "note": o.optional_note,
            "created_at": o.created_at.isoformat(),
        }
        for o in overrides.override_history(db, result_id)
    ]


# --- lessons ------------------------------------------------------------


def _lesson_read(record: GeneratedLesson) -> LessonRead:
    return LessonRead(
        id=record.id,
        session_id=record.session_id,
        main_misconception=record.main_misconception,
        provider=record.provider,
        is_fallback=record.is_fallback,
        lesson=record.lesson_json,
        created_at=record.created_at,
    )


@router.post("/sessions/{session_id}/lesson", response_model=LessonRead, tags=["lessons"])
async def create_lesson(
    session_id: int,
    db: Session = Depends(get_session),
    provider: AIProvider = Depends(get_provider),
) -> LessonRead:
    session = _get_session_or_404(db, session_id)
    current = radar.compute_radar(db, session_id)
    try:
        record = await lessons.generate_lesson(db, provider, session, current)
    except lessons.LessonNotReady as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _lesson_read(record)


@router.get("/sessions/{session_id}/lesson", response_model=LessonRead, tags=["lessons"])
def get_lesson(session_id: int, db: Session = Depends(get_session)) -> LessonRead:
    _get_session_or_404(db, session_id)
    record = lessons.latest_lesson(db, session_id)
    if record is None:
        raise HTTPException(status_code=404, detail="No lesson has been generated.")
    return _lesson_read(record)


@router.get("/lessons", response_model=list[LessonRead], tags=["lessons"])
def list_lessons(
    db: Session = Depends(get_session),
    user: UserAccount = Depends(auth.current_user),
) -> list[LessonRead]:
    query = select(GeneratedLesson).join(ClassSession).join(SchoolClass)
    if user.role == AccountRole.TEACHER:
        query = query.where(SchoolClass.teacher_id == user.teacher_id)
    records = db.exec(query.order_by(GeneratedLesson.created_at.desc())).all()
    return [_lesson_read(record) for record in records]


# --- export -------------------------------------------------------------


@router.get("/sessions/{session_id}/export.csv", tags=["export"])
def export_csv(session_id: int, db: Session = Depends(get_session)) -> Response:
    session = _get_session_or_404(db, session_id)
    body = export.export_session_csv(db, session)
    return Response(
        content=body,
        media_type="text/csv",
        headers={
            "Content-Disposition": (
                f'attachment; filename="samajh-session-{session_id}.csv"'
            )
        },
    )
