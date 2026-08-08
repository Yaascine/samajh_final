"""Tests for the scanner-independent Phase 6 backend image pipeline."""

from __future__ import annotations

import hashlib
from pathlib import Path

import cv2
import numpy as np
import pytest

from samajh_api.core.config import Settings
from samajh_api.domain.templates import load_template
from samajh_api.pipeline.images import (
    ImagePipelineError,
    align_and_decode,
    crop_regions,
    hamming_distance,
    ingest_image,
    validate_image,
)

FIXTURES = Path(__file__).parent / "fixtures"
TEMPLATE_ID = "grade5-fractions-unlike-v1"


def fixture_bytes(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def settings(tmp_path: Path, **overrides) -> Settings:
    return Settings(samajh_data_dir=tmp_path, **overrides)


def test_validation_uses_bytes_not_just_the_content_type(tmp_path):
    with pytest.raises(ImagePipelineError, match="do not match") as caught:
        validate_image(b"this is not a jpeg", "image/jpeg", settings(tmp_path))
    assert caught.value.code == "media_type_mismatch"
    assert caught.value.http_status == 415


@pytest.mark.parametrize("media_type", ["text/plain", "image/gif", "application/octet-stream"])
def test_validation_rejects_unapproved_media_types(tmp_path, media_type):
    with pytest.raises(ImagePipelineError) as caught:
        validate_image(fixture_bytes("ticket-a-perspective.jpg"), media_type, settings(tmp_path))
    assert caught.value.code == "unsupported_media_type"


def test_validation_rejects_empty_oversized_and_tiny_images(tmp_path):
    with pytest.raises(ImagePipelineError) as empty:
        validate_image(b"", "image/jpeg", settings(tmp_path))
    assert empty.value.code == "empty_upload"

    data = fixture_bytes("ticket-a-perspective.jpg")
    with pytest.raises(ImagePipelineError) as large:
        validate_image(data, "image/jpeg", settings(tmp_path, samajh_max_upload_bytes=len(data) - 1))
    assert large.value.code == "upload_too_large"

    tiny = np.full((40, 40, 3), 255, np.uint8)
    ok, encoded = cv2.imencode(".png", tiny)
    assert ok
    with pytest.raises(ImagePipelineError) as too_small:
        validate_image(encoded.tobytes(), "image/png", settings(tmp_path))
    assert too_small.value.code == "image_too_small"


def test_perspective_correction_decodes_qr_and_normalizes_to_template(tmp_path):
    data = fixture_bytes("ticket-a-perspective.jpg")
    validated = validate_image(data, "image/jpeg", settings(tmp_path))
    aligned = align_and_decode(validated.pixels)
    template = load_template(TEMPLATE_ID)

    assert aligned.qr_payload.ticket_id == "T-4KQ7BM"
    assert aligned.qr_payload.template_id == TEMPLATE_ID
    assert aligned.pixels.shape[:2] == (
        int(template.normalized_height),
        int(template.normalized_width),
    )

    # Alignment is anchored on marker centres declared in the JSON.
    gray = cv2.cvtColor(aligned.pixels, cv2.COLOR_BGR2GRAY)
    for marker in template.corner_markers:
        x = int(marker.x + marker.width / 2)
        y = int(marker.y + marker.height / 2)
        assert gray[y, x] < 50


def test_every_template_region_is_cropped_at_declared_dimensions(tmp_path):
    validated = validate_image(
        fixture_bytes("ticket-b-perspective.png"), "image/png", settings(tmp_path)
    )
    aligned = align_and_decode(validated.pixels)
    crops = crop_regions(aligned)

    assert set(crops) == {region.id for region in aligned.template.regions}
    for region in aligned.template.regions:
        crop = crops[region.id]
        assert crop.shape[1] == int(round(region.width))
        assert crop.shape[0] == int(round(region.height))
        # The fixture gives every declared evidence area a non-white fill.
        assert float(crop.mean()) < 248


def test_unreadable_qr_fails_without_guessing_a_template(tmp_path):
    validated = validate_image(
        fixture_bytes("ticket-no-qr.jpg"), "image/jpeg", settings(tmp_path)
    )
    with pytest.raises(ImagePipelineError) as caught:
        align_and_decode(validated.pixels)
    assert caught.value.code == "qr_unreadable"


def test_ingest_preserves_original_and_writes_lossless_artifacts(tmp_path):
    data = fixture_bytes("ticket-a-perspective.jpg")
    result = ingest_image(data, "image/jpeg", settings(tmp_path))

    assert result.original_path.read_bytes() == data
    assert hashlib.sha256(result.original_path.read_bytes()).hexdigest() == result.metadata["source_sha256"]
    assert result.corrected_path.is_file()
    assert set(result.evidence_paths) == {region.id for region in result.template.regions}
    assert all(path.is_file() for path in result.evidence_paths.values())
    assert len(result.perceptual_hash) == 16
    assert result.metadata["normalized_width"] == 1000
    assert result.metadata["normalized_height"] == 1414


def test_qr_region_hash_separates_duplicates_from_different_tickets(tmp_path):
    first = ingest_image(
        fixture_bytes("ticket-a-perspective.jpg"), "image/jpeg", settings(tmp_path)
    )
    reexposed = ingest_image(
        fixture_bytes("ticket-a-reexposed.jpg"), "image/jpeg", settings(tmp_path)
    )
    other = ingest_image(
        fixture_bytes("ticket-b-perspective.png"), "image/png", settings(tmp_path)
    )

    assert hamming_distance(first.perceptual_hash, reexposed.perceptual_hash) <= 8
    assert hamming_distance(first.perceptual_hash, other.perceptual_hash) > 8


def test_hamming_distance_rejects_malformed_hashes():
    with pytest.raises(ValueError, match="hexadecimal"):
        hamming_distance("not-a-hash", "1234")
