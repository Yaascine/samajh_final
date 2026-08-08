"""End-to-end API tests over the whole teacher workflow.

The centrepiece is ``test_full_teacher_workflow``, which walks the exact path
a teacher takes -- create session, process tickets, read the radar, work the
review queue, correct a result, watch the radar move, generate the Urdu plan,
export the CSV -- through HTTP only, with no direct service calls.
"""

from __future__ import annotations

import csv
import io

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine

from samajh_api.ai.factory import get_provider
from samajh_api.ai.providers import MockAIProvider
from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.domain.categories import Category
from samajh_api.main import app
from samajh_api.services import export

# Mirrors the seed distribution: five clean, four component-addition, two bad
# common denominators, one arithmetic slip, one blank, two unreadable, plus
# one deliberately uncertain ticket to populate the review queue.
WORKFLOW_TICKETS = [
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


@pytest.fixture
def client(tmp_path):
    """A TestClient wired to an isolated database and the deterministic mock."""
    engine = create_engine(
        f"sqlite:///{tmp_path / 'test.db'}", connect_args={"check_same_thread": False}
    )
    SQLModel.metadata.create_all(engine)

    def override_session():
        with Session(engine) as session:
            yield session

    def override_settings():
        return Settings(
            samajh_ai_provider="mock",
            samajh_data_dir=tmp_path,
            samajh_confidence_threshold=0.85,
        )

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_provider] = lambda: MockAIProvider()
    app.dependency_overrides[get_settings] = override_settings

    with TestClient(app) as test_client:
        yield test_client

    app.dependency_overrides.clear()


def make_session(client: TestClient) -> int:
    client.post("/teachers/demo")
    class_id = client.post("/classes", json={"name": "5-A", "grade": 5}).json()["id"]
    response = client.post(
        "/sessions", json={"class_id": class_id, "expected_ticket_count": 15, "preferred_language": "ur"}
    )
    assert response.status_code == 201
    return response.json()["id"]


def add_tickets(client: TestClient, session_id: int, tickets=WORKFLOW_TICKETS) -> None:
    for code, q1, q2, q3 in tickets:
        response = client.post(
            f"/sessions/{session_id}/tickets",
            json={
                "anonymous_ticket_code": code,
                "seat_number": code[-2:],
                "fixtures": {"q1": q1, "q2": q2, "q3": q3},
            },
        )
        assert response.status_code == 201, response.text


# --- the full workflow --------------------------------------------------


def test_full_teacher_workflow(client: TestClient):
    """create session -> tickets -> radar -> review -> override -> lesson -> CSV."""

    # 1. Create a session.
    session_id = make_session(client)
    assert client.get(f"/sessions/{session_id}").json()["radar_confirmed"] is False

    # 2. Add and process 15 demo tickets, three questions each.
    add_tickets(client, session_id)

    status = client.get(f"/sessions/{session_id}/processing-status").json()
    assert status["total"] == 15
    assert status["processed"] + status["needs_review"] == 15

    # 3. Retrieve the radar.
    radar = client.get(f"/sessions/{session_id}/radar").json()
    assert radar["tickets_captured"] == 15
    assert radar["results_total"] == 45
    assert radar["largest_misconception"] == "ADDED_NUMERATORS_AND_DENOMINATORS"
    assert radar["has_unreviewed"] is True

    misconceptions = {s["category"] for s in radar["slices"] if s["is_misconception"]}
    assert len(misconceptions) >= 2, "demo must show more than one misconception"

    # Shares are over confirmed results only, so they sum to 1 across slices
    # even though unresolved results exist.
    assert sum(s["share"] for s in radar["slices"]) == pytest.approx(1.0)
    assert radar["results_confirmed"] < radar["results_total"]

    # 4. Retrieve the review queue.
    queue = client.get(f"/sessions/{session_id}/review-queue").json()
    assert queue, "the demo must leave something for the teacher to decide"
    assert all(r["status"] == "needs_review" for r in queue)
    # Least-confident first: that is where teacher attention is worth most.
    confidences = [r["combined_confidence"] for r in queue]
    assert confidences == sorted(confidences)
    # Every queued item carries the evidence needed to decide.
    assert all(r["anonymous_ticket_code"] for r in queue)
    assert all(r["printed_question"] for r in queue)
    assert all(r["uncertainty_reason"] for r in queue)

    # 5. Override one result.
    target = queue[0]
    before_confirmed = radar["results_confirmed"]

    override = client.post(
        f"/question-results/{target['id']}/override",
        json={
            "new_category": "ADDED_NUMERATORS_AND_DENOMINATORS",
            "note": "Read it on paper; the denominators were added.",
        },
    )
    assert override.status_code == 200
    corrected = override.json()
    assert corrected["current_category"] == "ADDED_NUMERATORS_AND_DENOMINATORS"
    # The machine's original verdict survives the correction.
    assert corrected["original_category"] != corrected["current_category"]
    assert corrected["was_corrected"] is True
    assert corrected["status"] == "overridden"

    # 6. The radar recalculates immediately.
    after = client.get(f"/sessions/{session_id}/radar").json()
    assert after["results_confirmed"] == before_confirmed + 1
    assert after["teacher_correction_count"] >= 1
    remaining = client.get(f"/sessions/{session_id}/review-queue").json()
    assert len(remaining) == len(queue) - 1

    history = client.get(f"/question-results/{target['id']}/history").json()
    assert len(history) == 1
    assert history[0]["new_category"] == "ADDED_NUMERATORS_AND_DENOMINATORS"

    # 7. Confirm the radar and generate the Urdu lesson.
    client.post(f"/sessions/{session_id}/confirm-radar")
    lesson_response = client.post(f"/sessions/{session_id}/lesson")
    assert lesson_response.status_code == 200

    lesson = lesson_response.json()
    assert lesson["main_misconception"] == "ADDED_NUMERATORS_AND_DENOMINATORS"
    # The mock provider is not real AI, so the plan must be labelled a fallback.
    assert lesson["is_fallback"] is True

    plan = lesson["lesson"]
    assert sum(s["duration_seconds"] for s in plan["sections"]) == 300
    assert len(plan["questions_to_ask_urdu"]) == 2
    assert plan["final_check_question"] and plan["expected_answer"]
    # The Urdu fields must actually be Urdu.
    assert any("؀" <= ch <= "ۿ" for ch in plan["teacher_explanation_urdu"])
    assert any("؀" <= ch <= "ۿ" for ch in plan["analogy_urdu"])

    assert client.get(f"/sessions/{session_id}/lesson").json()["id"] == lesson["id"]

    # 8. Export the CSV.
    csv_response = client.get(f"/sessions/{session_id}/export.csv")
    assert csv_response.status_code == 200
    assert "text/csv" in csv_response.headers["content-type"]
    assert "attachment" in csv_response.headers["content-disposition"]

    body = csv_response.text
    assert "# RESULTS" in body and "# TEACHER_OVERRIDES" in body

    # No server paths anywhere in the export.
    assert not export.contains_filesystem_paths(body)

    results_block = body.split("# TEACHER_OVERRIDES")[0].replace("# RESULTS\n", "")
    rows = list(csv.DictReader(io.StringIO(results_block.strip())))
    assert rows
    # Only settled conclusions are exported.
    assert all(r["status"] in ("confirmed", "overridden") for r in rows)
    assert all(r["current_category"] != "NEEDS_TEACHER_REVIEW" for r in rows)
    assert any(r["was_corrected"] == "yes" for r in rows)
    assert "has_evidence_crop" in rows[0]
    assert "evidence_crop_path" not in rows[0]

    overrides_block = body.split("# TEACHER_OVERRIDES")[1]
    override_rows = list(csv.DictReader(io.StringIO(overrides_block.strip())))
    assert len(override_rows) >= 1
    assert override_rows[0]["new_category"] == "ADDED_NUMERATORS_AND_DENOMINATORS"
    assert override_rows[0]["note"]


# --- individual endpoint behaviour --------------------------------------


def test_teacher_language_preference_persists(client: TestClient):
    teacher = client.post("/teachers/demo").json()
    changed = client.patch(
        f"/teachers/{teacher['id']}", json={"preferred_language": "ur"}
    )
    assert changed.status_code == 200
    assert client.post("/teachers/demo").json()["preferred_language"] == "ur"


def test_health_endpoints(client: TestClient):
    assert client.get("/health").json()["status"] == "ok"

    ai = client.get("/health/ai").json()
    assert ai["available"] is True
    # The mock must never claim to be real AI.
    assert ai["real_ai"] is False
    assert "Demo data" in ai["message"]

    storage = client.get("/health/storage").json()
    assert storage["writable"] is True
    assert storage["free_bytes"] > 0


def test_demo_mode_is_deterministic_labelled_and_idempotent(client: TestClient):
    first = client.post("/demo/seed?preferred_language=en")
    second = client.post("/demo/seed?preferred_language=en")
    assert first.status_code == 200
    assert second.json()["id"] == first.json()["id"]
    assert "Demo data" in first.json()["class_name"]
    radar = client.get(f"/sessions/{first.json()['id']}/radar").json()
    assert radar["tickets_captured"] == 15
    assert radar["results_total"] == 45
    evidence_url = client.get(f"/sessions/{first.json()['id']}/results").json()[0]["evidence_url"]
    evidence = client.get(evidence_url)
    assert evidence.status_code == 200
    assert evidence.headers["content-type"].startswith("image/png")


def test_categories_expose_urdu_labels(client: TestClient):
    categories = client.get("/categories").json()
    assert len(categories) == len(Category)
    assert all(c["label_ur"] for c in categories)


def test_templates_list_the_three_questions(client: TestClient):
    template = client.get("/templates").json()[0]
    assert template["template_id"] == "grade5-fractions-unlike-v1"
    assert [q["question_id"] for q in template["questions"]] == ["q1", "q2", "q3"]


def test_demo_teacher_is_idempotent(client: TestClient):
    first = client.post("/teachers/demo").json()
    second = client.post("/teachers/demo").json()
    assert first["id"] == second["id"]


def test_duplicate_ticket_code_is_rejected(client: TestClient):
    session_id = make_session(client)
    payload = {"anonymous_ticket_code": "T-001", "fixtures": {"q1": "correct"}}
    first = client.post(f"/sessions/{session_id}/tickets", json=payload)
    assert first.status_code == 201
    duplicate = client.post(f"/sessions/{session_id}/tickets", json=payload)
    assert duplicate.status_code == 409
    assert "Already captured" in duplicate.json()["detail"]


def test_ticket_response_never_exposes_filesystem_paths(client: TestClient):
    session_id = make_session(client)
    response = client.post(
        f"/sessions/{session_id}/tickets",
        json={"anonymous_ticket_code": "T-001", "fixtures": {"q1": "component"}},
    )
    body = response.text
    assert "evidence_crop_path" not in body
    assert "/Users/" not in body
    assert "/question-results/" in body  # a URL is offered instead


def test_evidence_and_categories_are_returned_for_each_result(client: TestClient):
    session_id = make_session(client)
    add_tickets(client, session_id, WORKFLOW_TICKETS[:3])

    results = client.get(f"/sessions/{session_id}/results").json()
    assert len(results) == 9
    for result in results:
        assert result["anonymous_ticket_code"]
        assert result["question_id"] in ("q1", "q2", "q3")
        assert result["category_label_en"] and result["category_label_ur"]
        assert 0.0 <= result["combined_confidence"] <= 1.0
        assert result["original_category"] and result["current_category"]


def test_results_can_be_filtered_by_category(client: TestClient):
    session_id = make_session(client)
    add_tickets(client, session_id)

    filtered = client.get(
        f"/sessions/{session_id}/results",
        params={"category": "ADDED_NUMERATORS_AND_DENOMINATORS"},
    ).json()
    assert filtered
    assert all(
        r["current_category"] == "ADDED_NUMERATORS_AND_DENOMINATORS" for r in filtered
    )


def test_excluding_a_result_removes_it_from_the_radar(client: TestClient):
    session_id = make_session(client)
    add_tickets(client, session_id, WORKFLOW_TICKETS[:5])

    before = client.get(f"/sessions/{session_id}/radar").json()["results_confirmed"]
    confirmed = [
        r
        for r in client.get(f"/sessions/{session_id}/results").json()
        if r["status"] == "confirmed"
    ]
    client.patch(
        f"/question-results/{confirmed[0]['id']}",
        json={"exclude": True, "note": "Torn ticket."},
    )
    after = client.get(f"/sessions/{session_id}/radar").json()["results_confirmed"]
    assert after == before - 1


def test_lesson_is_refused_before_anything_is_confirmed(client: TestClient):
    session_id = make_session(client)
    response = client.post(f"/sessions/{session_id}/lesson")
    assert response.status_code == 409
    assert "confirmed" in response.json()["detail"]


def test_lesson_404_before_generation(client: TestClient):
    session_id = make_session(client)
    assert client.get(f"/sessions/{session_id}/lesson").status_code == 404


def test_unknown_session_returns_404_not_500(client: TestClient):
    for path in ("", "/radar", "/review-queue", "/export.csv", "/processing-status"):
        assert client.get(f"/sessions/9999{path}").status_code == 404


def test_export_of_empty_session_is_valid_csv(client: TestClient):
    session_id = make_session(client)
    body = client.get(f"/sessions/{session_id}/export.csv").text
    assert "# RESULTS" in body
    assert "anonymous_ticket_code" in body


def test_session_lifecycle(client: TestClient):
    session_id = make_session(client)
    assert client.get(f"/sessions/{session_id}").json()["status"] == "scanning"

    client.patch(f"/sessions/{session_id}", json={"expected_ticket_count": 22})
    assert client.get(f"/sessions/{session_id}").json()["expected_ticket_count"] == 22

    completed = client.post(f"/sessions/{session_id}/complete").json()
    assert completed["status"] == "completed"
    assert completed["completed_at"] is not None


def test_no_student_name_field_anywhere_in_the_api(client: TestClient):
    """Privacy is structural: there is no field to accidentally populate."""
    session_id = make_session(client)
    add_tickets(client, session_id, WORKFLOW_TICKETS[:2])

    for path in (
        f"/sessions/{session_id}/results",
        f"/sessions/{session_id}/radar",
        f"/sessions/{session_id}/review-queue",
    ):
        body = client.get(path).text.lower()
        assert "student_name" not in body
        assert '"name"' not in body
