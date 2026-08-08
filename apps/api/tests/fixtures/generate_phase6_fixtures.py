"""Regenerate deterministic Phase 6 backend image fixtures.

The pages are drawn from the production template JSON, then photographed
through a known perspective transform. They test backend geometry and storage;
they are not evidence of real-camera or handwriting accuracy.
"""

from __future__ import annotations

import sys
from pathlib import Path

import cv2
import numpy as np

API_ROOT = Path(__file__).resolve().parents[2]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from samajh_api.domain.templates import load_template  # noqa: E402
from samajh_api.services.printing import qr_data_uri  # noqa: E402
from samajh_api.services.tickets_batch import QRPayload  # noqa: E402

import base64  # noqa: E402


TEMPLATE_ID = "grade5-fractions-unlike-v1"
FIXTURE_DIR = Path(__file__).resolve().parent


def _rect(rect) -> tuple[tuple[int, int], tuple[int, int]]:
    return (
        (int(round(rect.x)), int(round(rect.y))),
        (int(round(rect.right)), int(round(rect.bottom))),
    )


def render_page(ticket_code: str, *, include_qr: bool = True) -> np.ndarray:
    template = load_template(TEMPLATE_ID)
    page = np.full(
        (int(template.normalized_height), int(template.normalized_width), 3),
        255,
        dtype=np.uint8,
    )
    cv2.rectangle(page, *_rect(template.border), (20, 20, 20), 6)
    for marker in template.corner_markers:
        cv2.rectangle(page, *_rect(marker), (15, 15, 15), -1)

    if include_qr:
        raw = QRPayload(template_id=TEMPLATE_ID, ticket_id=ticket_code).to_compact_json()
        encoded = qr_data_uri(raw, box_pixels=int(template.qr.width)).split(",", 1)[1]
        qr = cv2.imdecode(np.frombuffer(base64.b64decode(encoded), np.uint8), cv2.IMREAD_COLOR)
        left, top, right, bottom = template.qr.to_pixels(page.shape[1], page.shape[0])
        page[top:bottom, left:right] = cv2.resize(qr, (right - left, bottom - top))

    cv2.putText(page, "Fractions Exit Ticket", (145, 85), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (20, 20, 20), 2)
    cv2.putText(page, ticket_code, (145, 245), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (20, 20, 20), 2)

    colours = [
        (210, 235, 255),
        (220, 255, 220),
        (255, 230, 210),
        (240, 220, 255),
        (220, 245, 245),
        (245, 235, 220),
    ]
    answers = ["1/2 + 1/4 = 2/6", "2/6", "2/3 + 1/6 = 5/6", "5/6", "NO", "different denominators"]
    for index, (region, colour, answer) in enumerate(zip(template.regions, colours, answers)):
        top_left, bottom_right = _rect(region)
        cv2.rectangle(page, top_left, bottom_right, colour, -1)
        cv2.rectangle(page, top_left, bottom_right, (125, 125, 125), 2)
        baseline_y = min(bottom_right[1] - 12, top_left[1] + max(32, int(region.height / 2)))
        cv2.putText(
            page,
            answer,
            (top_left[0] + 12, baseline_y),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.64 if index != 5 else 0.55,
            (35, 35, 35),
            2,
            cv2.LINE_AA,
        )
    return page


def photograph(page: np.ndarray, *, variant: int = 0) -> np.ndarray:
    height, width = page.shape[:2]
    source = np.float32([[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]])
    targets = [
        np.float32([[170, 105], [1320, 180], [1385, 1715], [95, 1790]]),
        np.float32([[205, 135], [1355, 120], [1320, 1740], [125, 1765]]),
    ]
    target = targets[variant]
    transform = cv2.getPerspectiveTransform(source, target)
    photo = np.full((1900, 1500, 3), (198, 193, 184), dtype=np.uint8)
    warped = cv2.warpPerspective(page, transform, (photo.shape[1], photo.shape[0]))
    mask = cv2.warpPerspective(np.full((height, width), 255, np.uint8), transform, (photo.shape[1], photo.shape[0]))
    photo[mask > 0] = warped[mask > 0]
    return photo


def write_fixture(name: str, pixels: np.ndarray, extension: str) -> None:
    parameters = [cv2.IMWRITE_JPEG_QUALITY, 92] if extension == ".jpg" else [cv2.IMWRITE_PNG_COMPRESSION, 5]
    ok, encoded = cv2.imencode(extension, pixels, parameters)
    if not ok:
        raise RuntimeError(f"Could not encode {name}")
    (FIXTURE_DIR / name).write_bytes(encoded.tobytes())


def main() -> None:
    ticket_a = render_page("T-4KQ7BM")
    ticket_b = render_page("T-8VR3DZ")
    no_qr = render_page("T-4KQ7BM", include_qr=False)
    write_fixture("ticket-a-perspective.jpg", photograph(ticket_a, variant=0), ".jpg")
    write_fixture("ticket-a-reexposed.jpg", photograph(ticket_a, variant=1), ".jpg")
    write_fixture("ticket-b-perspective.png", photograph(ticket_b, variant=0), ".png")
    write_fixture("ticket-no-qr.jpg", photograph(no_qr, variant=0), ".jpg")


if __name__ == "__main__":
    main()
