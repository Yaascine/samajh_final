"""HTTP and persistence tests for the independent Phase 6 upload backend."""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine, select

from samajh_api.ai.factory import get_provider
from samajh_api.ai.providers import MockAIProvider
from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.main import app
from samajh_api.models.entities import ClassSession, ProcessingEvent, ProcessingStatus, Ticket
from samajh_api.pipeline.images import align_and_decode, qr_region_hash, validate_image
from samajh_api.pipeline.images import ImagePipelineError
from samajh_api.services import uploads as upload_service

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def upload_app(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'upload-test.db'}",
        connect_args={"check_same_thread": False},
    )
    SQLModel.metadata.create_all(engine)
    configured = Settings(
        samajh_ai_provider="mock",
        samajh_data_dir=tmp_path,
        samajh_duplicate_hamming_max=8,
    )

    def override_session():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_provider] = lambda: MockAIProvider()
    app.dependency_overrides[get_settings] = lambda: configured

    with TestClient(app) as client:
        client.post("/teachers/demo")
        class_id = client.post("/classes", json={"name": "5-A"}).json()["id"]
        session_id = client.post("/sessions", json={"class_id": class_id}).json()["id"]
        yield client, engine, configured, session_id

    app.dependency_overrides.clear()


def upload(client: TestClient, session_id: int, fixture: str, media_type: str, **data):
    payload = (FIXTURES / fixture).read_bytes()
    return client.post(
        f"/sessions/{session_id}/tickets/upload",
        files={"image": (fixture, payload, media_type)},
        data=data,
    )


def test_upload_persists_ticket_artifacts_manifest_and_events(upload_app):
    client, engine, settings, session_id = upload_app
    source = (FIXTURES / "ticket-a-perspective.jpg").read_bytes()
    response = upload(
        client,
        session_id,
        "ticket-a-perspective.jpg",
        "image/jpeg",
        seat_number="07",
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["anonymous_ticket_code"] == "T-4KQ7BM"
    assert body["seat_number"] == "07"
    assert body["source_type"] == "file_upload"
    assert body["processing_status"] == "received"
    assert body["results"] == []  # Phase 7 has not started.
    assert "image_path" not in response.text
    assert str(settings.samajh_data_dir) not in response.text

    with Session(engine) as db:
        ticket = db.get(Ticket, body["id"])
        assert ticket is not None
        assert ticket.processing_status is ProcessingStatus.RECEIVED
        assert Path(ticket.original_image_path).read_bytes() == source
        assert Path(ticket.corrected_image_path).is_file()
        assert len(ticket.perceptual_hash) == 16
        manifest = ticket.quality_metadata_json["evidence_regions"]
        assert set(manifest) == {
            "q1_work",
            "q1_answer",
            "q2_work",
            "q2_answer",
            "q3_choice",
            "q3_explanation",
        }
        assert all(Path(path).is_file() for path in manifest.values())

        events = db.exec(
            select(ProcessingEvent)
            .where(ProcessingEvent.ticket_id == ticket.id)
            .order_by(ProcessingEvent.id)
        ).all()
        assert [event.stage for event in events] == [
            "upload",
            "validate",
            "original_preservation",
            "perspective_correction",
            "qr_decode",
            "template_identification",
            "perceptual_hash",
            "evidence_crop",
            "phase6_complete",
        ]
        assert all(event.status == "ok" for event in events)
        assert events[-1].metadata_json["next_stage"] == "phase7_extraction"


def test_client_capture_id_makes_upload_retry_idempotent(upload_app):
    client, engine, _, session_id = upload_app
    first = upload(
        client,
        session_id,
        "ticket-a-perspective.jpg",
        "image/jpeg",
        client_capture_id="local-capture-123",
    )
    retry = upload(
        client,
        session_id,
        "ticket-a-perspective.jpg",
        "image/jpeg",
        client_capture_id="local-capture-123",
    )
    assert first.status_code == 201
    assert retry.status_code == 201
    assert retry.json()["id"] == first.json()["id"]
    with Session(engine) as db:
        tickets = db.exec(select(Ticket)).all()
        assert len(tickets) == 1
        assert tickets[0].client_capture_id == "local-capture-123"


def test_original_corrected_and_region_evidence_are_served_without_paths(upload_app):
    client, _, _, session_id = upload_app
    source = (FIXTURES / "ticket-a-perspective.jpg").read_bytes()
    ticket = upload(client, session_id, "ticket-a-perspective.jpg", "image/jpeg").json()

    original = client.get(f"/tickets/{ticket['id']}/original")
    assert original.status_code == 200
    assert original.content == source
    assert original.headers["content-type"].startswith("image/jpeg")

    corrected = client.get(f"/tickets/{ticket['id']}/corrected")
    assert corrected.status_code == 200
    decoded = cv2.imdecode(np.frombuffer(corrected.content, np.uint8), cv2.IMREAD_COLOR)
    assert decoded.shape[:2] == (1414, 1000)

    evidence = client.get(f"/tickets/{ticket['id']}/evidence/q2_answer")
    assert evidence.status_code == 200
    crop = cv2.imdecode(np.frombuffer(evidence.content, np.uint8), cv2.IMREAD_COLOR)
    assert crop.shape[:2] == (72, 380)
    assert client.get(f"/tickets/{ticket['id']}/evidence/not-a-region").status_code == 404


def test_exact_qr_duplicate_is_rejected_and_audited(upload_app):
    client, engine, _, session_id = upload_app
    first = upload(client, session_id, "ticket-a-perspective.jpg", "image/jpeg")
    second = upload(client, session_id, "ticket-a-reexposed.jpg", "image/jpeg")

    assert first.status_code == 201
    assert second.status_code == 409
    assert second.json()["detail"] == {
        "code": "duplicate_ticket",
        "message": "Already captured.",
        "existing_ticket_id": first.json()["id"],
    }
    with Session(engine) as db:
        assert len(db.exec(select(Ticket)).all()) == 1
        event = db.exec(
            select(ProcessingEvent).where(ProcessingEvent.stage == "duplicate")
        ).one()
        assert event.status == "rejected"
        assert event.metadata_json["method"] == "qr_ticket_id"
        assert event.ticket_id == first.json()["id"]


def test_perceptual_hash_duplicate_fallback_is_enforced(upload_app):
    client, engine, configured, session_id = upload_app
    data = (FIXTURES / "ticket-b-perspective.png").read_bytes()
    validated = validate_image(data, "image/png", configured)
    candidate_hash = qr_region_hash(align_and_decode(validated.pixels))

    with Session(engine) as db:
        existing = Ticket(
            session_id=session_id,
            anonymous_ticket_code="T-OLDER2",
            perceptual_hash=candidate_hash,
        )
        db.add(existing)
        db.commit()

    response = upload(client, session_id, "ticket-b-perspective.png", "image/png")
    assert response.status_code == 409
    with Session(engine) as db:
        event = db.exec(
            select(ProcessingEvent).where(ProcessingEvent.stage == "duplicate")
        ).one()
        assert event.metadata_json["method"] == "perceptual_hash"
        assert event.metadata_json["hamming_distance"] == 0


def test_bad_upload_and_unreadable_qr_are_persisted_as_failed_events(upload_app):
    client, engine, _, session_id = upload_app
    invalid = client.post(
        f"/sessions/{session_id}/tickets/upload",
        files={"image": ("fake.jpg", b"not an image", "image/jpeg")},
    )
    assert invalid.status_code == 415
    assert invalid.json()["detail"]["code"] == "media_type_mismatch"

    no_qr = upload(client, session_id, "ticket-no-qr.jpg", "image/jpeg")
    assert no_qr.status_code == 422
    assert no_qr.json()["detail"]["code"] == "qr_unreadable"

    with Session(engine) as db:
        failed = db.exec(
            select(ProcessingEvent)
            .where(ProcessingEvent.ticket_id.is_(None))
            .order_by(ProcessingEvent.id)
        ).all()
        assert [(event.stage, event.status) for event in failed] == [
            ("validate", "failed"),
            ("qr_decode", "failed"),
        ]
        assert failed[1].metadata_json["artifact_id"]
        assert "path" not in str(failed[1].metadata_json).lower()


def test_original_storage_failure_is_safe_and_audited(upload_app, monkeypatch):
    client, engine, _, session_id = upload_app

    def fail_preservation(*_args, **_kwargs):
        raise ImagePipelineError(
            "image_write_failed",
            "An image artifact could not be saved.",
            http_status=500,
        )

    monkeypatch.setattr(upload_service, "preserve_original", fail_preservation)
    response = upload(client, session_id, "ticket-a-perspective.jpg", "image/jpeg")
    assert response.status_code == 500
    assert response.json()["detail"]["code"] == "image_write_failed"
    assert "/Users/" not in response.text

    with Session(engine) as db:
        event = db.exec(
            select(ProcessingEvent).where(
                ProcessingEvent.stage == "original_preservation"
            )
        ).one()
        assert event.status == "failed"
        assert event.metadata_json["code"] == "image_write_failed"


def test_session_template_mismatch_is_rejected_before_ticket_creation(upload_app):
    client, engine, _, session_id = upload_app
    with Session(engine) as db:
        class_session = db.get(ClassSession, session_id)
        class_session.template_id = "future-template-v2"
        db.add(class_session)
        db.commit()

    response = upload(client, session_id, "ticket-a-perspective.jpg", "image/jpeg")
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "template_mismatch"
    with Session(engine) as db:
        assert db.exec(select(Ticket)).first() is None
        event = db.exec(
            select(ProcessingEvent).where(
                ProcessingEvent.stage == "template_identification"
            )
        ).one()
        assert event.status == "failed"


def test_stored_path_guard_refuses_database_path_outside_evidence_root(upload_app, tmp_path):
    client, engine, _, session_id = upload_app
    ticket_body = upload(
        client, session_id, "ticket-a-perspective.jpg", "image/jpeg"
    ).json()
    outside = tmp_path / "outside.png"
    outside.write_bytes(b"private")

    with Session(engine) as db:
        ticket = db.get(Ticket, ticket_body["id"])
        ticket.quality_metadata_json = ticket.quality_metadata_json | {
            "evidence_regions": {"q1_work": str(outside)}
        }
        db.add(ticket)
        db.commit()

    assert (
        client.get(f"/tickets/{ticket_body['id']}/evidence/q1_work").status_code
        == 404
    )
