"""Persist one validated ticket upload without starting Phase 7 extraction."""

from __future__ import annotations

from pathlib import Path

from sqlmodel import Session, select

from samajh_api.core.config import Settings
from samajh_api.models.entities import (
    ClassSession,
    ProcessingEvent,
    ProcessingStatus,
    SourceType,
    Ticket,
)
from samajh_api.pipeline.images import (
    ImagePipelineError,
    align_and_decode,
    hamming_distance,
    preserve_original,
    qr_region_hash,
    store_artifacts,
    validate_image,
)


class UploadError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        *,
        http_status: int = 422,
        existing_ticket_id: int | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.safe_message = message
        self.http_status = http_status
        self.existing_ticket_id = existing_ticket_id


def _event(
    db: Session,
    *,
    ticket_id: int | None,
    stage: str,
    status: str,
    message: str | None = None,
    metadata: dict | None = None,
) -> None:
    db.add(
        ProcessingEvent(
            ticket_id=ticket_id,
            stage=stage,
            status=status,
            message=message,
            metadata_json=metadata or {},
        )
    )


def _record_rejection(
    db: Session,
    error: ImagePipelineError | UploadError,
    *,
    stage: str,
    ticket_id: int | None = None,
    metadata: dict | None = None,
) -> None:
    _event(
        db,
        ticket_id=ticket_id,
        stage=stage,
        status="failed" if stage != "duplicate" else "rejected",
        message=error.safe_message,
        metadata={"code": error.code} | (metadata or {}),
    )
    db.commit()


def _pipeline_stage(code: str) -> str:
    if code in {
        "unsupported_media_type",
        "empty_upload",
        "upload_too_large",
        "media_type_mismatch",
        "invalid_image",
        "image_too_small",
        "too_many_pixels",
    }:
        return "validate"
    if code == "markers_not_found":
        return "perspective_correction"
    if code.startswith("qr_"):
        return "qr_decode"
    return "artifact_storage"


def _find_duplicate(
    db: Session,
    session_id: int,
    ticket_code: str,
    perceptual_hash: str,
    threshold: int,
) -> tuple[Ticket, str, int | None] | None:
    tickets = db.exec(select(Ticket).where(Ticket.session_id == session_id)).all()
    for existing in tickets:
        if existing.anonymous_ticket_code == ticket_code:
            return existing, "qr_ticket_id", 0

    nearest: tuple[Ticket, int] | None = None
    for existing in tickets:
        if not existing.perceptual_hash:
            continue
        try:
            distance = hamming_distance(existing.perceptual_hash, perceptual_hash)
        except ValueError:
            continue
        if distance <= threshold and (nearest is None or distance < nearest[1]):
            nearest = (existing, distance)
    if nearest is not None:
        return nearest[0], "perceptual_hash", nearest[1]
    return None


def ingest_upload(
    db: Session,
    class_session: ClassSession,
    data: bytes,
    media_type: str,
    settings: Settings,
    *,
    seat_number: str | None = None,
    client_capture_id: str | None = None,
) -> Ticket:
    """Run and persist Phase 6 only, leaving the ticket ready for Phase 7."""
    if client_capture_id:
        existing = db.exec(
            select(Ticket).where(Ticket.client_capture_id == client_capture_id)
        ).first()
        if existing is not None:
            if existing.session_id != class_session.id:
                raise UploadError(
                    "idempotency_conflict",
                    "This queued capture belongs to a different session.",
                    http_status=409,
                )
            return existing
    try:
        image = validate_image(data, media_type, settings)
    except ImagePipelineError as exc:
        _record_rejection(
            db,
            exc,
            stage="validate",
            metadata={"declared_media_type": media_type, "received_bytes": len(data)},
        )
        raise UploadError(exc.code, exc.safe_message, http_status=exc.http_status) from exc

    try:
        artifact_id, original_path = preserve_original(image, settings)
    except ImagePipelineError as exc:
        _record_rejection(db, exc, stage="original_preservation")
        raise UploadError(exc.code, exc.safe_message, http_status=exc.http_status) from exc
    try:
        aligned = align_and_decode(image.pixels)
    except ImagePipelineError as exc:
        _record_rejection(
            db,
            exc,
            stage=_pipeline_stage(exc.code),
            metadata={"artifact_id": artifact_id, "source_sha256": image.sha256},
        )
        raise UploadError(exc.code, exc.safe_message, http_status=exc.http_status) from exc

    if aligned.template.template_id != class_session.template_id:
        error = UploadError(
            "template_mismatch",
            "This ticket belongs to a different template than the selected session.",
        )
        _record_rejection(
            db,
            error,
            stage="template_identification",
            metadata={
                "artifact_id": artifact_id,
                "decoded_template_id": aligned.template.template_id,
                "session_template_id": class_session.template_id,
            },
        )
        raise error

    perceptual_hash = qr_region_hash(aligned)
    duplicate = _find_duplicate(
        db,
        class_session.id,
        aligned.qr_payload.ticket_id,
        perceptual_hash,
        settings.samajh_duplicate_hamming_max,
    )
    if duplicate is not None:
        existing, method, distance = duplicate
        error = UploadError(
            "duplicate_ticket",
            "Already captured.",
            http_status=409,
            existing_ticket_id=existing.id,
        )
        _record_rejection(
            db,
            error,
            stage="duplicate",
            ticket_id=existing.id,
            metadata={
                "artifact_id": artifact_id,
                "method": method,
                "hamming_distance": distance,
                "candidate_ticket_code": aligned.qr_payload.ticket_id,
            },
        )
        raise error

    ticket = Ticket(
        session_id=class_session.id,
        client_capture_id=client_capture_id,
        anonymous_ticket_code=aligned.qr_payload.ticket_id,
        seat_number=seat_number,
        qr_payload_json=aligned.qr_payload.model_dump(mode="json"),
        source_type=SourceType.FILE_UPLOAD,
        processing_status=ProcessingStatus.RECEIVED,
        original_image_path=str(original_path),
        perceptual_hash=perceptual_hash,
    )
    db.add(ticket)
    db.commit()
    db.refresh(ticket)

    try:
        artifacts = store_artifacts(
            image,
            aligned,
            settings,
            artifact_id=artifact_id,
            original_path=original_path,
        )
    except ImagePipelineError as exc:
        ticket.processing_status = ProcessingStatus.FAILED
        db.add(ticket)
        _record_rejection(db, exc, stage="artifact_storage", ticket_id=ticket.id)
        raise UploadError(exc.code, exc.safe_message, http_status=exc.http_status) from exc

    ticket.corrected_image_path = str(artifacts.corrected_path)
    ticket.quality_metadata_json = artifacts.metadata | {
        "artifact_id": artifacts.artifact_id,
        "template_id": artifacts.template.template_id,
        # Internal storage manifest. Serializers deliberately never expose it.
        "evidence_regions": {
            region_id: str(path) for region_id, path in artifacts.evidence_paths.items()
        },
    }
    db.add(ticket)

    successful_stages = (
        ("upload", {"received_bytes": len(data)}),
        ("validate", {"media_type": image.media_type, "source_sha256": image.sha256}),
        ("original_preservation", {"artifact_id": artifact_id}),
        ("perspective_correction", {"width": artifacts.metadata["normalized_width"], "height": artifacts.metadata["normalized_height"]}),
        ("qr_decode", {"ticket_code": ticket.anonymous_ticket_code}),
        ("template_identification", {"template_id": artifacts.template.template_id}),
        ("perceptual_hash", {"hash": artifacts.perceptual_hash}),
        ("evidence_crop", {"region_ids": sorted(artifacts.evidence_paths)}),
        ("phase6_complete", {"next_stage": "phase7_extraction"}),
    )
    for stage, metadata in successful_stages:
        _event(
            db,
            ticket_id=ticket.id,
            stage=stage,
            status="ok",
            metadata=metadata,
        )
    db.commit()
    db.refresh(ticket)
    return ticket


def resolve_stored_path(path_value: str | None, root: Path) -> Path | None:
    """Resolve a DB path only when it remains inside its configured store."""
    if not path_value:
        return None
    root = root.resolve()
    candidate = Path(path_value).resolve()
    if not candidate.is_relative_to(root) or not candidate.is_file():
        return None
    return candidate


def evidence_path(ticket: Ticket, region_id: str, settings: Settings) -> Path | None:
    manifest = ticket.quality_metadata_json.get("evidence_regions", {})
    if not isinstance(manifest, dict):
        return None
    value = manifest.get(region_id)
    return resolve_stored_path(value if isinstance(value, str) else None, settings.evidence_dir)
