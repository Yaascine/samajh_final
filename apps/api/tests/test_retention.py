from datetime import datetime, timedelta, timezone
import os

from samajh_api.core.config import Settings
from samajh_api.services.retention import purge_expired_images


def test_retention_removes_only_expired_image_tree_files(tmp_path):
    settings = Settings(samajh_data_dir=tmp_path, samajh_image_retention_days=30)
    settings.ensure_directories()
    old = settings.uploads_dir / "old.webp"
    recent = settings.evidence_dir / "recent.png"
    database = settings.samajh_data_dir / "samajh.db"
    old.write_bytes(b"old")
    recent.write_bytes(b"recent")
    database.write_bytes(b"database")
    now = datetime.now(timezone.utc)
    old_time = (now - timedelta(days=31)).timestamp()
    os.utime(old, (old_time, old_time))
    assert purge_expired_images(settings, now) == 1
    assert not old.exists()
    assert recent.exists()
    assert database.exists()
