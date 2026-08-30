"""Opt-in integration with the real local qwen3-vl model and handwriting.

Run explicitly with::

    SAMAJH_RUN_OLLAMA_INTEGRATION=1 python -m pytest -q \
      tests/test_real_ollama_integration.py

This file never substitutes a mock when the flag is enabled.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine, select

from samajh_api.ai.factory import get_provider
from samajh_api.ai.ollama_provider import OllamaAIProvider
from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.domain import topics
from samajh_api.main import app
from samajh_api.models.entities import ProcessingEvent

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.mark.integration
@pytest.mark.asyncio
async def test_real_qwen3_vl_reads_existing_handwritten_fraction_image():
    if os.getenv("SAMAJH_RUN_OLLAMA_INTEGRATION") != "1":
        pytest.skip("set SAMAJH_RUN_OLLAMA_INTEGRATION=1 to contact local Ollama")

    configured_image = os.getenv("SAMAJH_REAL_IMAGE_PATH")
    if not configured_image:
        pytest.skip("set SAMAJH_REAL_IMAGE_PATH to an authorized handwritten sample")
    image = Path(configured_image)
    if not image.is_file():
        pytest.skip(f"real handwritten image is not available: {image.name}")

    provider = OllamaAIProvider(
        model="qwen3-vl:8b",
        timeout_seconds=120,
        max_concurrency=1,
    )
    health = await provider.health_check()
    assert health.available, health.message

    result = await provider.extract_student_work(
        str(image), topics.question("q1").to_context()
    )
    assert result.visible_work
    assert result.final_answer == "2/6"
    assert "1/2" in result.visible_work
    assert "1/4" in result.visible_work
    assert result.provider_confidence > 0


@pytest.mark.integration
def test_real_ollama_processes_phase6_manifest_end_to_end(tmp_path):
    if os.getenv("SAMAJH_RUN_OLLAMA_INTEGRATION") != "1":
        pytest.skip("set SAMAJH_RUN_OLLAMA_INTEGRATION=1 to contact local Ollama")

    engine = create_engine(
        f"sqlite:///{tmp_path / 'real-ollama.db'}",
        connect_args={"check_same_thread": False},
    )
    SQLModel.metadata.create_all(engine)
    settings = Settings(samajh_data_dir=tmp_path, samajh_ai_max_concurrency=1)
    provider = OllamaAIProvider(
        model="qwen3-vl:8b", timeout_seconds=120, max_concurrency=1
    )

    def override_session():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_provider] = lambda: provider
    try:
        with TestClient(app) as client:
            client.post("/teachers/demo")
            class_id = client.post("/classes", json={"name": "5-A"}).json()["id"]
            session_id = client.post(
                "/sessions", json={"class_id": class_id}
            ).json()["id"]
            source = FIXTURES / "ticket-a-perspective.jpg"
            uploaded = client.post(
                f"/sessions/{session_id}/tickets/upload",
                files={"image": (source.name, source.read_bytes(), "image/jpeg")},
            )
            assert uploaded.status_code == 201, uploaded.text

            processed = client.post(
                f"/tickets/{uploaded.json()['id']}/process"
            )
            assert processed.status_code == 200, processed.text
            assert len(processed.json()["results"]) == 3
            assert processed.json()["processing_status"] in {
                "processed",
                "needs_review",
            }

        with Session(engine) as db:
            completed = db.exec(
                select(ProcessingEvent).where(
                    ProcessingEvent.stage == "phase7_complete"
                )
            ).one()
            latency = completed.metadata_json["latency"]
            print(f"phase7_latency={latency}")
            assert latency["ollama_latency_ms"] > 0
            assert latency["total_ticket_ms"] >= latency["ollama_latency_ms"]
    finally:
        app.dependency_overrides.clear()
