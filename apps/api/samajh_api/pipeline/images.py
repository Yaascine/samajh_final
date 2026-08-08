"""Authoritative backend image ingestion for a single exit ticket.

The browser decides when a frame is worth sending. This module distrusts that
decision: it validates and preserves the exact upload, finds the four printed
markers again at full resolution, aligns the page, decodes the QR, resolves the
versioned template, and cuts every evidence region declared by that template.

No crop coordinate or QR location is duplicated here. Geometry always comes
from ``packages/ticket-templates/*.json`` through ``domain.templates``.
"""

from __future__ import annotations

import hashlib
import os
import uuid
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path
from typing import Callable

import cv2
import numpy as np

from samajh_api.core.config import Settings
from samajh_api.domain import templates
from samajh_api.domain.templates import TicketTemplate
from samajh_api.services.tickets_batch import QRPayload, parse_qr_payload


class ImagePipelineError(Exception):
    """A safe, classified failure suitable for an HTTP response and audit."""

    def __init__(self, code: str, message: str, *, http_status: int = 422):
        super().__init__(message)
        self.code = code
        self.safe_message = message
        self.http_status = http_status


@dataclass(frozen=True)
class ValidatedImage:
    data: bytes
    pixels: np.ndarray
    media_type: str
    extension: str
    sha256: str

    @property
    def width(self) -> int:
        return int(self.pixels.shape[1])

    @property
    def height(self) -> int:
        return int(self.pixels.shape[0])


@dataclass(frozen=True)
class AlignedTicket:
    pixels: np.ndarray
    template: TicketTemplate
    qr_payload: QRPayload
    qr_points: np.ndarray
    marker_points: np.ndarray


@dataclass(frozen=True)
class StoredArtifacts:
    artifact_id: str
    original_path: Path
    corrected_path: Path
    evidence_paths: dict[str, Path]
    perceptual_hash: str
    template: TicketTemplate
    qr_payload: QRPayload
    metadata: dict


_SIGNATURES: dict[str, tuple[str, Callable[[bytes], bool]]] = {
    "image/jpeg": ("jpg", lambda data: data.startswith(b"\xff\xd8\xff")),
    "image/png": ("png", lambda data: data.startswith(b"\x89PNG\r\n\x1a\n")),
    "image/webp": (
        "webp",
        lambda data: len(data) >= 12
        and data.startswith(b"RIFF")
        and data[8:12] == b"WEBP",
    ),
}


def validate_image(data: bytes, declared_media_type: str, settings: Settings) -> ValidatedImage:
    """Validate transport, signature, decodeability and decoded dimensions."""
    media_type = (declared_media_type or "").split(";", 1)[0].strip().lower()
    if media_type not in settings.samajh_allowed_upload_types:
        raise ImagePipelineError(
            "unsupported_media_type",
            "Upload a JPEG, PNG, or WebP image.",
            http_status=415,
        )
    if not data:
        raise ImagePipelineError("empty_upload", "The uploaded image is empty.")
    if len(data) > settings.samajh_max_upload_bytes:
        raise ImagePipelineError(
            "upload_too_large",
            f"The image exceeds the {settings.samajh_max_upload_bytes} byte limit.",
            http_status=413,
        )

    extension, signature_matches = _SIGNATURES[media_type]
    if not signature_matches(data):
        raise ImagePipelineError(
            "media_type_mismatch",
            "The file contents do not match the declared image type.",
            http_status=415,
        )

    encoded = np.frombuffer(data, dtype=np.uint8)
    pixels = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    if pixels is None or pixels.ndim != 3 or pixels.shape[2] != 3:
        raise ImagePipelineError("invalid_image", "The image could not be decoded.")

    height, width = pixels.shape[:2]
    if min(width, height) < settings.samajh_min_image_dimension:
        raise ImagePipelineError(
            "image_too_small",
            "The image resolution is too small to read an exit ticket.",
        )
    if width * height > settings.samajh_max_image_pixels:
        raise ImagePipelineError(
            "too_many_pixels",
            "The decoded image dimensions exceed the safe processing limit.",
            http_status=413,
        )

    return ValidatedImage(
        data=data,
        pixels=pixels,
        media_type=media_type,
        extension=extension,
        sha256=hashlib.sha256(data).hexdigest(),
    )


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        with temporary.open("xb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(path)
    except OSError as exc:
        raise ImagePipelineError(
            "image_write_failed",
            "An image artifact could not be saved.",
            http_status=500,
        ) from exc
    finally:
        temporary.unlink(missing_ok=True)


def preserve_original(
    image: ValidatedImage, settings: Settings, *, artifact_id: str | None = None
) -> tuple[str, Path]:
    """Store the byte-identical upload before any image transformation."""
    identifier = artifact_id or uuid.uuid4().hex
    path = settings.uploads_dir / f"{identifier}.{image.extension}"
    _atomic_write(path, image.data)
    return identifier, path


def _encode_png(pixels: np.ndarray) -> bytes:
    ok, encoded = cv2.imencode(".png", pixels, [cv2.IMWRITE_PNG_COMPRESSION, 3])
    if not ok:
        raise ImagePipelineError("image_write_failed", "An image artifact could not be saved.", http_status=500)
    return encoded.tobytes()


def _order_quad(points: np.ndarray) -> np.ndarray:
    """Return points in image-space TL, TR, BR, BL order."""
    points = np.asarray(points, dtype=np.float32)
    sums = points.sum(axis=1)
    differences = np.diff(points, axis=1).reshape(-1)
    return np.array(
        [
            points[np.argmin(sums)],
            points[np.argmin(differences)],
            points[np.argmax(sums)],
            points[np.argmax(differences)],
        ],
        dtype=np.float32,
    )


def detect_marker_centres(pixels: np.ndarray) -> np.ndarray:
    """Locate the four solid marker squares and return TL, TR, BR, BL centres."""
    gray = cv2.cvtColor(pixels, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    _, mask = cv2.threshold(blurred, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    contours, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    image_area = float(gray.shape[0] * gray.shape[1])
    candidates: list[tuple[float, float, float]] = []

    for contour in contours:
        area = float(cv2.contourArea(contour))
        if not image_area * 0.00035 <= area <= image_area * 0.025:
            continue
        x, y, width, height = cv2.boundingRect(contour)
        if min(width, height) < 12:
            continue
        ratio = width / float(height)
        fill = area / float(width * height)
        if not 0.62 <= ratio <= 1.38 or fill < 0.72:
            continue
        candidates.append((x + width / 2.0, y + height / 2.0, area))

    # Large, solid candidates are overwhelmingly likely to be markers. The
    # cap also makes the combination search bounded on text-heavy photographs.
    candidates = sorted(candidates, key=lambda item: item[2], reverse=True)[:24]
    if len(candidates) < 4:
        raise ImagePipelineError(
            "markers_not_found",
            "All four printed corner markers must be visible.",
        )

    best_points: np.ndarray | None = None
    best_area = 0.0
    for group in combinations(candidates, 4):
        points = np.array([[item[0], item[1]] for item in group], dtype=np.float32)
        hull = cv2.convexHull(points)
        if len(hull) != 4:
            continue
        quad_area = float(cv2.contourArea(hull))
        if quad_area > best_area:
            best_area = quad_area
            best_points = points

    if best_points is None or best_area < image_area * 0.08:
        raise ImagePipelineError(
            "markers_not_found",
            "All four printed corner markers must be visible.",
        )
    return _order_quad(best_points)


def _template_marker_centres(template: TicketTemplate) -> np.ndarray:
    by_id = {marker.id: marker for marker in template.corner_markers}
    return np.array(
        [
            [by_id["tl"].x + by_id["tl"].width / 2, by_id["tl"].y + by_id["tl"].height / 2],
            [by_id["tr"].x + by_id["tr"].width / 2, by_id["tr"].y + by_id["tr"].height / 2],
            [by_id["br"].x + by_id["br"].width / 2, by_id["br"].y + by_id["br"].height / 2],
            [by_id["bl"].x + by_id["bl"].width / 2, by_id["bl"].y + by_id["bl"].height / 2],
        ],
        dtype=np.float32,
    )


def align_and_decode(pixels: np.ndarray) -> AlignedTicket:
    """Try every template and rotation; the QR selects the valid alignment."""
    source_markers = detect_marker_centres(pixels)
    detector = cv2.QRCodeDetector()
    matches: list[tuple[float, AlignedTicket]] = []

    for template_id in templates.available_templates():
        template = templates.get_template(template_id)
        target_markers = _template_marker_centres(template)
        output_size = (int(template.normalized_width), int(template.normalized_height))

        for shift in range(4):
            shifted_source = np.roll(source_markers, shift, axis=0)
            transform = cv2.getPerspectiveTransform(shifted_source, target_markers)
            corrected = cv2.warpPerspective(
                pixels,
                transform,
                output_size,
                flags=cv2.INTER_CUBIC,
                borderMode=cv2.BORDER_CONSTANT,
                borderValue=(255, 255, 255),
            )
            decoded, qr_points, _ = detector.detectAndDecode(corrected)
            payload = parse_qr_payload(decoded)
            if payload is None or payload.template_id != template.template_id or qr_points is None:
                continue

            points = np.asarray(qr_points, dtype=np.float32).reshape(-1, 2)
            centre = points.mean(axis=0)
            expected = np.array(
                [template.qr.x + template.qr.width / 2, template.qr.y + template.qr.height / 2],
                dtype=np.float32,
            )
            distance = float(np.linalg.norm(centre - expected))
            matches.append(
                (
                    distance,
                    AlignedTicket(
                        pixels=corrected,
                        template=template,
                        qr_payload=payload,
                        qr_points=points,
                        marker_points=source_markers,
                    ),
                )
            )

    if not matches:
        raise ImagePipelineError(
            "qr_unreadable",
            "The ticket QR code could not be read after alignment.",
        )

    distance, aligned = min(matches, key=lambda item: item[0])
    diagonal = float(
        np.hypot(aligned.template.normalized_width, aligned.template.normalized_height)
    )
    if distance > diagonal * 0.12:
        raise ImagePipelineError(
            "qr_misaligned",
            "The decoded QR code is not in the template's declared location.",
        )
    return aligned


def crop_regions(aligned: AlignedTicket) -> dict[str, np.ndarray]:
    """Cut every region declared by the resolved template JSON."""
    height, width = aligned.pixels.shape[:2]
    crops: dict[str, np.ndarray] = {}
    for region in aligned.template.regions:
        left, top, right, bottom = region.to_pixels(width, height)
        crop = aligned.pixels[top:bottom, left:right]
        if crop.size == 0:
            raise ImagePipelineError(
                "invalid_crop",
                f"Template region {region.id} produced an empty crop.",
                http_status=500,
            )
        crops[region.id] = crop.copy()
    return crops


def difference_hash(pixels: np.ndarray) -> str:
    """Return a stable 64-bit difference hash as 16 lowercase hex digits."""
    gray = cv2.cvtColor(pixels, cv2.COLOR_BGR2GRAY) if pixels.ndim == 3 else pixels
    reduced = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    bits = reduced[:, 1:] > reduced[:, :-1]
    value = 0
    for bit in bits.reshape(-1):
        value = (value << 1) | int(bit)
    return f"{value:016x}"


def qr_region_hash(aligned: AlignedTicket) -> str:
    """Hash only the QR rectangle declared by the resolved template."""
    left, top, right, bottom = aligned.template.qr.to_pixels(
        aligned.pixels.shape[1], aligned.pixels.shape[0]
    )
    return difference_hash(aligned.pixels[top:bottom, left:right])


def hamming_distance(first: str, second: str) -> int:
    try:
        return (int(first, 16) ^ int(second, 16)).bit_count()
    except (TypeError, ValueError) as exc:
        raise ValueError("Perceptual hashes must be hexadecimal strings.") from exc


def store_artifacts(
    image: ValidatedImage,
    aligned: AlignedTicket,
    settings: Settings,
    *,
    artifact_id: str | None = None,
    original_path: Path | None = None,
) -> StoredArtifacts:
    """Persist corrected page and lossless evidence crops beside the original."""
    if original_path is None:
        identifier, original_path = preserve_original(image, settings, artifact_id=artifact_id)
    else:
        identifier = artifact_id or original_path.stem

    corrected_path = settings.corrected_dir / f"{identifier}.png"
    _atomic_write(corrected_path, _encode_png(aligned.pixels))

    crops = crop_regions(aligned)
    evidence_paths: dict[str, Path] = {}
    for region_id, crop in crops.items():
        path = settings.evidence_dir / identifier / f"{region_id}.png"
        _atomic_write(path, _encode_png(crop))
        evidence_paths[region_id] = path

    perceptual_hash = qr_region_hash(aligned)
    metadata = {
        "source_width": image.width,
        "source_height": image.height,
        "source_bytes": len(image.data),
        "source_sha256": image.sha256,
        "media_type": image.media_type,
        "normalized_width": aligned.pixels.shape[1],
        "normalized_height": aligned.pixels.shape[0],
        "marker_centres": aligned.marker_points.round(2).tolist(),
        "evidence_region_ids": sorted(evidence_paths),
    }
    return StoredArtifacts(
        artifact_id=identifier,
        original_path=original_path,
        corrected_path=corrected_path,
        evidence_paths=evidence_paths,
        perceptual_hash=perceptual_hash,
        template=aligned.template,
        qr_payload=aligned.qr_payload,
        metadata=metadata,
    )


def ingest_image(
    data: bytes, declared_media_type: str, settings: Settings
) -> StoredArtifacts:
    """Run validation through durable evidence storage for one upload."""
    image = validate_image(data, declared_media_type, settings)
    artifact_id, original_path = preserve_original(image, settings)
    aligned = align_and_decode(image.pixels)
    return store_artifacts(
        image,
        aligned,
        settings,
        artifact_id=artifact_id,
        original_path=original_path,
    )
