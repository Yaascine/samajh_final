"""Phase 7 processing tests using explicitly labelled mock AI providers.

These tests exercise real Phase 6 image ingestion, manifests and crop
composition.  Model responses are scripted and are never presented as real AI.
The opt-in real Ollama test lives in ``test_real_ollama_integration.py``.
"""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path

import cv2
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine, select

from samajh_api.ai.base import ClassificationResult, LessonContext, QuestionContext, RemedialLesson
from samajh_api.ai.factory import get_provider
from samajh_api.ai.ollama_provider import (
    ProviderExtractionError,
    ProviderTimeoutError,
)
from samajh_api.ai.schemas import AIHealth, ExtractionResult
from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.domain.categories import Category
from samajh_api.main import app
from samajh_api.models.entities import (
    ProcessingEvent,
    ProcessingStatus,
    QuestionResult,
    Ticket,
)

FIXTURES = Path(__file__).parent / "fixtures"

SUCCESSFUL_RESPONSES = {
    "q1": {
        "visible_work": "1/2 + 1/4 = 2/6",
        "final_answer": "2/6",
        "normalized_steps": ["1/2 + 1/4", "2/6"],
        "readability": "clear",
        "uncertain_characters": [],
        "provider_confidence": 0.95,
    },
    "q2": {
        "visible_work": "2/3 + 1/6 = 4/6 + 1/6 = 5/6",
        "final_answer": "5/6",
        "normalized_steps": ["2/3 + 1/6", "4/6 + 1/6", "5/6"],
        "readability": "clear",
        "uncertain_characters": [],
        "provider_confidence": 0.95,
    },
    "q3": {
        "visible_work": "No, the denominators cannot just be added.",
        "final_answer": "No",
        "normalized_steps": [],
        "readability": "clear",
        "uncertain_characters": [],
        "provider_confidence": 0.95,
    },
}


class ScriptedPhase7Provider:
    """Deterministic mock used only by Phase 7 tests."""

    name = "mock-phase7-scripted"
    real_ai = False

    def __init__(self, responses=None, *, health: AIHealth | None = None, errors=None):
        self.responses = deepcopy(responses or SUCCESSFUL_RESPONSES)
        self.health = health or AIHealth(
            provider=self.name,
            available=True,
            model="scripted-fixtures-not-ai",
            real_ai=False,
            message="Explicit mocked Phase 7 provider.",
        )
        self.errors = errors or {}
        self.calls: list[tuple[str, str]] = []

    async def extract_student_work(
        self, image_path: str, question_context: QuestionContext
    ) -> ExtractionResult:
        self.calls.append((question_context.question_id, image_path))
        error = self.errors.get(question_context.question_id)
        if error is not None:
            raise error
        return ExtractionResult.model_validate(
            self.responses[question_context.question_id]
        )

    async def classify_difficult_case(
        self, extraction: ExtractionResult, question_context: QuestionContext
    ) -> ClassificationResult:
        raise AssertionError("Phase 7 classification must remain deterministic")

    async def generate_remedial_lesson(
        self, lesson_context: LessonContext
    ) -> RemedialLesson:
        raise AssertionError("Lesson generation is outside Phase 7")

    async def health_check(self) -> AIHealth:
        return self.health


@pytest.fixture
def phase7_app(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'phase7-test.db'}",
        connect_args={"check_same_thread": False},
    )
    SQLModel.metadata.create_all(engine)
    settings = Settings(
        samajh_ai_provider="mock",
        samajh_data_dir=tmp_path,
        samajh_confidence_threshold=0.85,
        samajh_ai_max_concurrency=1,
    )
    provider = ScriptedPhase7Provider()

    def override_session():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_provider] = lambda: provider

    with TestClient(app) as client:
        client.post("/teachers/demo")
        class_id = client.post("/classes", json={"name": "5-A"}).json()["id"]
        session_id = client.post(
            "/sessions", json={"class_id": class_id}
        ).json()["id"]
        yield client, engine, settings, provider, session_id

    app.dependency_overrides.clear()


def _upload(client: TestClient, session_id: int) -> dict:
    path = FIXTURES / "ticket-a-perspective.jpg"
    response = client.post(
        f"/sessions/{session_id}/tickets/upload",
        files={"image": (path.name, path.read_bytes(), "image/jpeg")},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _process(client: TestClient, ticket_id: int):
    return client.post(f"/tickets/{ticket_id}/process")


def test_successful_three_question_ticket_uses_only_question_crops(phase7_app):
    client, _, _, provider, session_id = phase7_app
    ticket = _upload(client, session_id)

    response = _process(client, ticket["id"])

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["processing_status"] == "processed"
    assert [result["question_id"] for result in body["results"]] == ["q1", "q2", "q3"]
    assert [result["current_category"] for result in body["results"]] == [
        "ADDED_NUMERATORS_AND_DENOMINATORS",
        "CORRECT",
        "CORRECT",
    ]
    assert [question_id for question_id, _ in provider.calls] == ["q1", "q2", "q3"]

    shapes = {
        question_id: cv2.imread(path).shape[:2]
        for question_id, path in provider.calls
    }
    assert shapes == {"q1": (220, 880), "q2": (220, 880), "q3": (180, 880)}


def test_deterministic_rule_match_and_original_current_categories_persist(phase7_app):
    client, engine, _, _, session_id = phase7_app
    ticket = _upload(client, session_id)
    assert _process(client, ticket["id"]).status_code == 200

    with Session(engine) as db:
        q1 = db.exec(
            select(QuestionResult)
            .where(QuestionResult.ticket_id == ticket["id"])
            .where(QuestionResult.question_id == "q1")
        ).one()
        assert q1.rule_id == "fraction_direct_component_addition_v1"
        assert q1.original_category is Category.ADDED_NUMERATORS_AND_DENOMINATORS
        assert q1.current_category is q1.original_category


def test_low_confidence_abstains_to_teacher_review(phase7_app):
    client, _, _, provider, session_id = phase7_app
    provider.responses["q1"]["provider_confidence"] = 0.4
    ticket = _upload(client, session_id)

    body = _process(client, ticket["id"]).json()
    q1 = next(result for result in body["results"] if result["question_id"] == "q1")
    assert body["processing_status"] == "needs_review"
    assert q1["current_category"] == "NEEDS_TEACHER_REVIEW"
    assert q1["combined_confidence"] < 0.85
    assert q1["status"] == "needs_review"


def test_unreadable_answer_is_persisted_without_a_guess(phase7_app):
    client, _, _, provider, session_id = phase7_app
    provider.responses["q2"] = {
        "visible_work": None,
        "final_answer": None,
        "normalized_steps": [],
        "readability": "unreadable",
        "uncertain_characters": ["?"],
        "provider_confidence": 0.0,
    }
    ticket = _upload(client, session_id)

    body = _process(client, ticket["id"]).json()
    q2 = next(result for result in body["results"] if result["question_id"] == "q2")
    assert q2["original_category"] == "UNREADABLE"
    assert q2["visible_work"] is None and q2["final_answer"] is None
    assert q2["status"] == "needs_review"


def test_missing_crop_routes_only_that_question_to_review(phase7_app):
    client, engine, _, provider, session_id = phase7_app
    ticket_body = _upload(client, session_id)
    with Session(engine) as db:
        ticket = db.get(Ticket, ticket_body["id"])
        metadata = deepcopy(ticket.quality_metadata_json)
        metadata["evidence_regions"].pop("q2_answer")
        ticket.quality_metadata_json = metadata
        db.add(ticket)
        db.commit()

    body = _process(client, ticket_body["id"]).json()
    q2 = next(result for result in body["results"] if result["question_id"] == "q2")
    assert q2["original_category"] == "NEEDS_TEACHER_REVIEW"
    assert "unavailable for q2" in q2["uncertainty_reason"]
    assert [question_id for question_id, _ in provider.calls] == ["q1", "q3"]

    with Session(engine) as db:
        event = db.exec(
            select(ProcessingEvent)
            .where(ProcessingEvent.ticket_id == ticket_body["id"])
            .where(ProcessingEvent.stage == "evidence_preparation")
            .where(ProcessingEvent.status == "failed")
        ).one()
        assert event.metadata_json["failure_code"] == "missing_crop"


def test_ollama_timeout_is_safe_and_stops_further_model_calls(phase7_app):
    client, _, _, provider, session_id = phase7_app
    provider.errors["q1"] = ProviderTimeoutError("Ollama timed out after 1 second.")
    ticket = _upload(client, session_id)

    body = _process(client, ticket["id"]).json()
    assert body["processing_status"] == "needs_review"
    assert len(provider.calls) == 1
    assert all(result["current_category"] == "NEEDS_TEACHER_REVIEW" for result in body["results"])
    assert all(result["visible_work"] is None for result in body["results"])


@pytest.mark.parametrize(
    ("health", "failure_code"),
    [
        (
            AIHealth(
                provider="ollama",
                available=False,
                model="qwen3-vl:8b",
                real_ai=True,
                message="Ollama is not running or the model is unavailable.",
                last_error="ConnectError",
            ),
            "ollama_unavailable",
        ),
        (
            AIHealth(
                provider="ollama",
                available=False,
                model="qwen3-vl:8b",
                real_ai=True,
                message="Ollama is running but qwen3-vl:8b is not installed.",
                last_error="model_not_installed",
            ),
            "model_missing",
        ),
    ],
)
def test_provider_preflight_failure_persists_review_results(
    phase7_app, health, failure_code
):
    client, engine, _, provider, session_id = phase7_app
    provider.health = health
    ticket = _upload(client, session_id)

    response = _process(client, ticket["id"])
    assert response.status_code == 200
    assert response.json()["processing_status"] == "needs_review"
    assert len(response.json()["results"]) == 3
    assert provider.calls == []
    with Session(engine) as db:
        health_event = db.exec(
            select(ProcessingEvent)
            .where(ProcessingEvent.ticket_id == ticket["id"])
            .where(ProcessingEvent.stage == "provider_health")
        ).one()
        assert health_event.status == "failed"
        assert health_event.metadata_json["failure_code"] == failure_code


def test_malformed_output_after_retry_never_fabricates(phase7_app):
    client, _, _, provider, session_id = phase7_app
    provider.errors["q1"] = ProviderExtractionError(
        "Model output was malformed after one repair attempt."
    )
    ticket = _upload(client, session_id)

    body = _process(client, ticket["id"]).json()
    q1 = next(result for result in body["results"] if result["question_id"] == "q1")
    assert q1["original_category"] == "NEEDS_TEACHER_REVIEW"
    assert q1["visible_work"] is None
    assert q1["final_answer"] is None
    assert "malformed" in q1["uncertainty_reason"].lower()


def test_rule_model_disagreement_routes_to_review(phase7_app):
    client, engine, _, provider, session_id = phase7_app
    provider.responses["q1"]["final_answer"] = "3/4"
    ticket = _upload(client, session_id)

    body = _process(client, ticket["id"]).json()
    q1 = next(result for result in body["results"] if result["question_id"] == "q1")
    assert q1["current_category"] == "NEEDS_TEACHER_REVIEW"
    assert "conflicts" in q1["uncertainty_reason"]
    with Session(engine) as db:
        confidence_event = db.exec(
            select(ProcessingEvent)
            .where(ProcessingEvent.ticket_id == ticket["id"])
            .where(ProcessingEvent.stage == "confidence")
        ).first()
        assert confidence_event.metadata_json["outcome_code"] == "rule_model_disagreement"


def test_reprocessing_is_idempotent(phase7_app):
    client, engine, _, provider, session_id = phase7_app
    ticket = _upload(client, session_id)
    first = _process(client, ticket["id"])
    second = _process(client, ticket["id"])

    assert second.status_code == 200
    assert [item["id"] for item in second.json()["results"]] == [
        item["id"] for item in first.json()["results"]
    ]
    assert len(provider.calls) == 3
    with Session(engine) as db:
        assert len(db.exec(select(QuestionResult)).all()) == 3
        completes = db.exec(
            select(ProcessingEvent).where(ProcessingEvent.stage == "phase7_complete")
        ).all()
        assert len(completes) == 1


def test_processing_event_order_and_latency_metrics(phase7_app):
    client, engine, _, _, session_id = phase7_app
    ticket = _upload(client, session_id)
    assert _process(client, ticket["id"]).status_code == 200

    with Session(engine) as db:
        events = db.exec(
            select(ProcessingEvent)
            .where(ProcessingEvent.ticket_id == ticket["id"])
            .order_by(ProcessingEvent.id)
        ).all()
        phase7 = events[9:]
        per_question = [
            "evidence_preparation",
            "ollama_extraction",
            "deterministic_rules",
            "confidence",
            "result_persistence",
        ]
        assert [event.stage for event in phase7] == (
            ["phase7_started", "provider_health"]
            + per_question * 3
            + ["phase7_complete"]
        )
        assert [
            event.metadata_json["region_ids"]
            for event in phase7
            if event.stage == "evidence_preparation"
        ] == [
            ["q1_work", "q1_answer"],
            ["q2_work", "q2_answer"],
            ["q3_choice", "q3_explanation"],
        ]
        latency = phase7[-1].metadata_json["latency"]
        assert set(latency) == {
            "queue_wait_ms",
            "image_preparation_ms",
            "ollama_latency_ms",
            "rule_engine_latency_ms",
            "total_ticket_ms",
        }
        assert all(value >= 0 for value in latency.values())


def test_duplicate_active_process_request_returns_safe_conflict(phase7_app):
    client, engine, _, _, session_id = phase7_app
    ticket_body = _upload(client, session_id)
    with Session(engine) as db:
        ticket = db.get(Ticket, ticket_body["id"])
        ticket.processing_status = ProcessingStatus.PROCESSING
        db.add(ticket)
        db.commit()

    response = _process(client, ticket_body["id"])
    assert response.status_code == 409
    assert response.json()["detail"] == {
        "code": "ticket_already_processing",
        "message": "This ticket is already being processed.",
    }


def test_unexpected_provider_error_returns_safe_response_and_failed_state(phase7_app):
    client, engine, settings, provider, session_id = phase7_app
    provider.errors["q1"] = RuntimeError(f"secret path: {settings.evidence_dir}")
    ticket = _upload(client, session_id)

    response = _process(client, ticket["id"])
    assert response.status_code == 500
    assert response.json()["detail"] == {
        "code": "processing_failed",
        "message": "Ticket processing failed safely. No conclusion was fabricated.",
    }
    assert str(settings.evidence_dir) not in response.text
    with Session(engine) as db:
        stored = db.get(Ticket, ticket["id"])
        assert stored.processing_status is ProcessingStatus.FAILED
        assert db.exec(select(QuestionResult)).all() == []
