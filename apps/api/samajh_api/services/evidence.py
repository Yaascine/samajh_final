"""Question-scoped preparation of the normalized Phase 6 evidence crops.

The vision provider accepts one image per question.  The ticket template stores
work, answer, choice and explanation as separate lossless crops, so this module
composes only the regions belonging to the requested question into one neutral
PNG.  It never reads from the corrected page or from another question.
"""

from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from samajh_api.core.config import Settings
from samajh_api.domain.topics import QuestionDefinition
from samajh_api.models.entities import Ticket
from samajh_api.services.uploads import evidence_path


class EvidencePreparationError(RuntimeError):
    """A required stored crop is absent or cannot be decoded safely."""

    def __init__(self, code: str, safe_message: str):
        super().__init__(safe_message)
        self.code = code
        self.safe_message = safe_message


@dataclass(frozen=True)
class PreparedEvidence:
    path: Path
    region_ids: tuple[str, ...]
    width: int
    height: int
    byte_count: int


def _decode_crop(path: Path, question_id: str) -> np.ndarray:
    try:
        encoded = np.frombuffer(path.read_bytes(), dtype=np.uint8)
        crop = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    except OSError as exc:
        raise EvidencePreparationError(
            "missing_crop",
            f"Required evidence is unavailable for {question_id}.",
        ) from exc
    if crop is None or crop.size == 0:
        raise EvidencePreparationError(
            "invalid_crop",
            f"Required evidence could not be read for {question_id}.",
        )
    return crop


def _compose(crops: list[np.ndarray]) -> np.ndarray:
    """Stack crops in template order without resizing or adding semantic text."""
    gap = 16
    width = max(crop.shape[1] for crop in crops)
    height = sum(crop.shape[0] for crop in crops) + gap * (len(crops) - 1)
    canvas = np.full((height, width, 3), 255, dtype=np.uint8)
    top = 0
    for crop in crops:
        crop_height, crop_width = crop.shape[:2]
        canvas[top : top + crop_height, :crop_width] = crop
        top += crop_height + gap
    return canvas


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
            temporary = Path(handle.name)
        os.replace(temporary, path)
    except OSError as exc:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
        raise EvidencePreparationError(
            "evidence_write_failed",
            "Prepared evidence could not be saved.",
        ) from exc


def prepare_question_evidence(
    ticket: Ticket,
    definition: QuestionDefinition,
    settings: Settings,
) -> PreparedEvidence:
    """Load and compose exactly the manifest crops required by one question."""
    if ticket.id is None:
        raise EvidencePreparationError(
            "ticket_not_persisted", "The ticket has not been stored yet."
        )

    paths: list[Path] = []
    for region_id in definition.evidence_region_ids:
        path = evidence_path(ticket, region_id, settings)
        if path is None:
            raise EvidencePreparationError(
                "missing_crop",
                f"Required evidence is unavailable for {definition.question_id}.",
            )
        paths.append(path)

    composed = _compose(
        [_decode_crop(path, definition.question_id) for path in paths]
    )
    ok, encoded = cv2.imencode(".png", composed)
    if not ok:
        raise EvidencePreparationError(
            "evidence_encode_failed", "Prepared evidence could not be encoded."
        )

    output = (
        settings.evidence_dir
        / "prepared"
        / f"ticket-{ticket.id}"
        / f"{definition.question_id}.png"
    )
    payload = encoded.tobytes()
    _atomic_write(output, payload)
    return PreparedEvidence(
        path=output,
        region_ids=definition.evidence_region_ids,
        width=int(composed.shape[1]),
        height=int(composed.shape[0]),
        byte_count=len(payload),
    )
