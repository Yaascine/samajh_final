"""Bounded local image-retention sweep."""

from datetime import datetime, timedelta, timezone
from pathlib import Path

from samajh_api.core.config import Settings


def purge_expired_images(settings: Settings, now: datetime | None = None) -> int:
    """Delete image files older than the configured period, never databases."""
    current = now or datetime.now(timezone.utc)
    cutoff = current - timedelta(days=settings.samajh_image_retention_days)
    removed = 0
    for root in (settings.uploads_dir, settings.corrected_dir, settings.evidence_dir):
        if not root.exists():
            continue
        for path in root.rglob("*"):
            if not path.is_file() or path.is_symlink():
                continue
            modified = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
            if modified < cutoff:
                path.unlink()
                removed += 1
    return removed
