"""Tests for the ticket template, batch generation and print rendering.

The load-bearing property is that the printed paper and the crop rectangles
come from one definition. If a region moves in the JSON, the box on the page
moves with it — otherwise the pipeline would quietly crop the wrong part of a
scan and hand a teacher someone else's working as evidence.
"""

from __future__ import annotations

import base64
import io
import json
import re

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from samajh_api.domain.templates import (
    Rect,
    TicketTemplate,
    available_templates,
    load_template,
)
from samajh_api.main import app
from samajh_api.services import printing, tickets_batch

TEMPLATE_ID = "grade5-fractions-unlike-v1"


@pytest.fixture(scope="module")
def template() -> TicketTemplate:
    return load_template(TEMPLATE_ID)


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


# --- template definition -------------------------------------------------


def test_shipped_template_loads_and_validates(template: TicketTemplate):
    assert template.template_id == TEMPLATE_ID
    assert template.schema_version == 1
    assert TEMPLATE_ID in available_templates()


def test_template_covers_the_three_questions(template: TicketTemplate):
    assert template.question_ids == ["q1", "q2", "q3"]
    assert {r.id for r in template.regions_for_question("q1")} == {
        "q1_work",
        "q1_answer",
    }
    assert {r.id for r in template.regions_for_question("q3")} == {
        "q3_choice",
        "q3_explanation",
    }


def test_regions_referenced_by_the_rule_engine_all_exist(template: TicketTemplate):
    """The evidence region each question points at must be a real region."""
    from samajh_api.domain import topics

    for definition in topics.QUESTIONS:
        assert template.region(definition.evidence_region_id) is not None


def test_unknown_template_raises():
    with pytest.raises(KeyError):
        load_template("no-such-template-v9")


def test_regions_have_room_for_a_child_to_write(template: TicketTemplate):
    """A working box under ~15mm on A5 cannot hold three lines of Grade 5 hand."""
    for region_id in ("q1_work", "q2_work", "q3_explanation"):
        region = template.region(region_id)
        height_mm = region.height / template.normalized_height * 210
        assert height_mm >= 15, f"{region_id} is only {height_mm:.1f}mm tall"


# --- geometry validation -------------------------------------------------


def base_payload(template: TicketTemplate) -> dict:
    return json.loads(template.model_dump_json())


def test_overlapping_regions_are_rejected(template: TicketTemplate):
    """Two crops overlapping means each captures the other's handwriting."""
    payload = base_payload(template)
    payload["regions"][1]["x"] = payload["regions"][0]["x"]
    payload["regions"][1]["y"] = payload["regions"][0]["y"]

    with pytest.raises(ValueError, match="overlap"):
        TicketTemplate.model_validate(payload)


def test_region_off_the_page_is_rejected(template: TicketTemplate):
    payload = base_payload(template)
    payload["regions"][0]["y"] = 1400

    with pytest.raises(ValueError, match="beyond the page"):
        TicketTemplate.model_validate(payload)


def test_region_overlapping_a_corner_marker_is_rejected(template: TicketTemplate):
    """The bug this caught during development: a crop containing a black square."""
    payload = base_payload(template)
    marker = payload["corner_markers"][2]  # bottom-left
    payload["regions"][-1]["x"] = marker["x"]
    payload["regions"][-1]["y"] = marker["y"]
    payload["regions"][-1]["width"] = 200
    payload["regions"][-1]["height"] = 60

    with pytest.raises(ValueError, match="corner marker"):
        TicketTemplate.model_validate(payload)


def test_region_overlapping_the_qr_is_rejected(template: TicketTemplate):
    payload = base_payload(template)
    payload["regions"][0]["x"] = payload["qr"]["x"]
    payload["regions"][0]["y"] = payload["qr"]["y"]
    payload["regions"][0]["width"] = 100
    payload["regions"][0]["height"] = 100

    with pytest.raises(ValueError, match="QR"):
        TicketTemplate.model_validate(payload)


def test_duplicate_region_ids_are_rejected(template: TicketTemplate):
    payload = base_payload(template)
    payload["regions"][1]["id"] = payload["regions"][0]["id"]

    with pytest.raises(ValueError, match="Duplicate region"):
        TicketTemplate.model_validate(payload)


def test_wrong_number_of_corner_markers_is_rejected(template: TicketTemplate):
    payload = base_payload(template)
    payload["corner_markers"] = payload["corner_markers"][:3]

    with pytest.raises(ValueError, match="four corner markers"):
        TicketTemplate.model_validate(payload)


# --- coordinate conversion ----------------------------------------------


def test_rect_to_percent_is_page_relative():
    rect = Rect(x=100, y=707, width=200, height=141.4)
    pct = rect.to_percent(1000, 1414)
    assert pct["left"] == pytest.approx(10.0)
    assert pct["top"] == pytest.approx(50.0)
    assert pct["width"] == pytest.approx(20.0)
    assert pct["height"] == pytest.approx(10.0)


def test_rect_to_pixels_scales_to_a_scan():
    rect = Rect(x=100, y=141.4, width=200, height=141.4)
    left, top, right, bottom = rect.to_pixels(2000, 2828)
    assert (left, top, right, bottom) == (200, 283, 600, 566)


def test_overlap_detection_is_exclusive_at_edges():
    a = Rect(x=0, y=0, width=10, height=10)
    touching = Rect(x=10, y=0, width=10, height=10)
    intersecting = Rect(x=9, y=0, width=10, height=10)
    assert not a.overlaps(touching)
    assert a.overlaps(intersecting)


# --- ticket codes --------------------------------------------------------


def test_codes_avoid_ambiguous_characters():
    """A teacher reads these aloud; 0/O and 1/I/L must not appear."""
    codes = [tickets_batch.generate_code() for _ in range(200)]
    body = "".join(c.split("-", 1)[1] for c in codes)
    assert not set(body) & set("01OILU")


def test_codes_are_unique_within_a_batch():
    batch = tickets_batch.generate_batch(TEMPLATE_ID, 60)
    codes = [t.ticket_code for t in batch.tickets]
    assert len(set(codes)) == 60


def test_generate_code_respects_existing_codes():
    taken = {tickets_batch.generate_code() for _ in range(20)}
    fresh = tickets_batch.generate_code(existing=taken)
    assert fresh not in taken


def test_batch_size_is_bounded():
    with pytest.raises(ValueError):
        tickets_batch.generate_batch(TEMPLATE_ID, 0)
    with pytest.raises(ValueError):
        tickets_batch.generate_batch(TEMPLATE_ID, 500)


@pytest.mark.parametrize(
    ("count", "sheets"), [(1, 1), (2, 1), (3, 2), (30, 15), (31, 16)]
)
def test_sheet_count_is_two_tickets_per_a4(count, sheets):
    assert tickets_batch.generate_batch(TEMPLATE_ID, count).sheet_count == sheets


def test_seat_numbers_are_opt_in():
    without = tickets_batch.generate_batch(TEMPLATE_ID, 3)
    assert all(t.seat_number is None for t in without.tickets)

    with_seats = tickets_batch.generate_batch(
        TEMPLATE_ID, 3, include_seat_numbers=True
    )
    assert [t.seat_number for t in with_seats.tickets] == ["01", "02", "03"]


# --- QR payload ----------------------------------------------------------


def test_qr_payload_carries_no_personal_information():
    batch = tickets_batch.generate_batch(
        TEMPLATE_ID, 1, class_name="5-A", grade=5, include_seat_numbers=True
    )
    payload = json.loads(batch.tickets[0].qr_payload.to_compact_json())

    assert set(payload) == {"schema_version", "template_id", "ticket_id"}
    # The class name and seat number stay off the paper's machine-readable part.
    assert "5-A" not in json.dumps(payload)
    assert "seat" not in json.dumps(payload).lower()


def test_qr_payload_round_trips():
    batch = tickets_batch.generate_batch(TEMPLATE_ID, 1)
    raw = batch.tickets[0].qr_payload.to_compact_json()
    parsed = tickets_batch.parse_qr_payload(raw)
    assert parsed is not None
    assert parsed.ticket_id == batch.tickets[0].ticket_code
    assert parsed.template_id == TEMPLATE_ID


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "not json",
        "[1,2,3]",
        '{"foo":"bar"}',
        '"just a string"',
        '{"schema_version":99,"template_id":"x","ticket_id":"y"}',
    ],
)
def test_foreign_qr_codes_are_rejected(raw):
    """A scanner sees product barcodes and wall posters too."""
    assert tickets_batch.parse_qr_payload(raw) is None


def test_printed_qr_decodes_with_opencv():
    """End-to-end: rendered PNG -> cv2.QRCodeDetector -> original ticket code.

    Uses the same detector the scan pipeline will use, so a QR that is too
    dense or too small to read fails here rather than in a classroom.
    """
    template = load_template(TEMPLATE_ID)
    batch = tickets_batch.generate_batch(TEMPLATE_ID, 3, class_name="5-A")
    html = printing.render_batch(template, batch)

    uris = re.findall(r"data:image/png;base64,([A-Za-z0-9+/=]+)", html)
    assert len(uris) == 3

    detector = cv2.QRCodeDetector()
    for ticket, uri in zip(batch.tickets, uris):
        image = Image.open(io.BytesIO(base64.b64decode(uri))).convert("RGB")
        array = cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR)
        decoded, _, _ = detector.detectAndDecode(array)

        payload = tickets_batch.parse_qr_payload(decoded)
        assert payload is not None, f"QR for {ticket.ticket_code} did not decode"
        assert payload.ticket_id == ticket.ticket_code


@pytest.mark.parametrize("ticket_code", ["T-675NPD", "T-632RGM"])
def test_qr_renderer_selects_a_readable_mask_for_sensitive_payloads(ticket_code):
    """Codes that exposed pattern-specific OpenCV failures stay printable."""
    raw = tickets_batch.QRPayload(
        template_id=TEMPLATE_ID, ticket_id=ticket_code
    ).to_compact_json()
    encoded = printing.qr_data_uri(raw).split(",", 1)[1]
    image = Image.open(io.BytesIO(base64.b64decode(encoded))).convert("RGB")
    decoded, _, _ = cv2.QRCodeDetector().detectAndDecode(
        cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR)
    )
    assert decoded == raw


# --- print rendering -----------------------------------------------------


def test_print_layout_pairs_tickets_onto_sheets(template: TicketTemplate):
    batch = tickets_batch.generate_batch(TEMPLATE_ID, 5)
    html = printing.render_batch(template, batch)

    assert html.count('class="sheet"') == 3
    # Six ticket slots: five real plus one blank, so the cut line never moves.
    assert html.count('class="ticket"') == 6


def test_every_region_is_drawn_at_its_declared_position(template: TicketTemplate):
    """The guarantee that print geometry and crop geometry cannot diverge."""
    batch = tickets_batch.generate_batch(TEMPLATE_ID, 1)
    html = printing.render_batch(template, batch)

    for region in template.regions:
        assert f'data-region="{region.id}"' in html

        expected_left = region.x / template.normalized_width * 100
        expected_top = region.y / template.normalized_height * 100
        assert f"left:{expected_left:.4f}%" in html
        assert f"top:{expected_top:.4f}%" in html


def test_printed_page_has_no_name_field(template: TicketTemplate):
    batch = tickets_batch.generate_batch(TEMPLATE_ID, 2, class_name="5-A")
    html = printing.render_batch(template, batch).lower()

    assert "do not write your name" in html
    assert "student name" not in html
    assert "name:" not in html


def test_ticket_code_is_printed_on_the_page(template: TicketTemplate):
    batch = tickets_batch.generate_batch(TEMPLATE_ID, 2)
    html = printing.render_batch(template, batch)
    for ticket in batch.tickets:
        assert ticket.ticket_code in html


def test_class_placeholder_is_filled(template: TicketTemplate):
    batch = tickets_batch.generate_batch(TEMPLATE_ID, 1, class_name="5-B", grade=5)
    html = printing.render_batch(template, batch)
    assert "5-B" in html
    assert "{class_name}" not in html
    assert "{ticket_code}" not in html


def test_print_css_targets_a4_landscape(template: TicketTemplate):
    html = printing.render_batch(
        template, tickets_batch.generate_batch(TEMPLATE_ID, 2)
    )
    assert "size:A4 landscape" in html.replace(" ", " ")
    assert "148.5mm" in html  # half of A4's long edge
    assert "@media print" in html


def test_urdu_labels_are_present(template: TicketTemplate):
    html = printing.render_batch(
        template, tickets_batch.generate_batch(TEMPLATE_ID, 1)
    )
    assert 'dir="rtl"' in html
    assert any("؀" <= ch <= "ۿ" for ch in html)


def test_rendering_is_self_contained(template: TicketTemplate):
    """A saved page must print correctly with no network access."""
    html = printing.render_batch(
        template, tickets_batch.generate_batch(TEMPLATE_ID, 2)
    )
    assert "http://" not in html.replace('lang="en"', "")
    assert "https://" not in html
    assert "<link" not in html
    assert "data:image/png;base64" in html


# --- endpoints -----------------------------------------------------------


def test_get_template_detail_exposes_regions(client: TestClient):
    body = client.get(f"/templates/{TEMPLATE_ID}").json()
    assert body["template_id"] == TEMPLATE_ID
    assert {r["id"] for r in body["regions"]} >= {"q1_work", "q1_answer"}
    assert len(body["corner_markers"]) == 4


def test_unknown_template_returns_404(client: TestClient):
    assert client.get("/templates/nope-v1").status_code == 404
    assert (
        client.post("/templates/nope-v1/ticket-batch", json={"count": 2}).status_code
        == 404
    )


def test_ticket_batch_endpoint(client: TestClient):
    body = client.post(
        f"/templates/{TEMPLATE_ID}/ticket-batch",
        json={"count": 7, "class_name": "5-A", "grade": 5},
    ).json()

    assert len(body["tickets"]) == 7
    assert body["sheet_count"] == 4
    codes = [t["ticket_code"] for t in body["tickets"]]
    assert len(set(codes)) == 7
    assert all(t["qr_payload"]["template_id"] == TEMPLATE_ID for t in body["tickets"])


def test_ticket_batch_rejects_absurd_counts(client: TestClient):
    assert (
        client.post(
            f"/templates/{TEMPLATE_ID}/ticket-batch", json={"count": 0}
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/templates/{TEMPLATE_ID}/ticket-batch", json={"count": 9999}
        ).status_code
        == 422
    )


def test_print_endpoint_returns_html(client: TestClient):
    response = client.get(
        f"/templates/{TEMPLATE_ID}/print", params={"count": 4, "class_name": "5-A"}
    )
    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]

    html = response.text
    assert html.count('class="sheet"') == 2
    assert html.count("data:image/png;base64") == 4
    assert "5-A" in html


def test_print_endpoint_rejects_bad_count(client: TestClient):
    response = client.get(f"/templates/{TEMPLATE_ID}/print", params={"count": 0})
    assert response.status_code == 422
