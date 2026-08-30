"""Central configuration. Every tunable threshold in Samajh resolves here.

Thresholds are deliberately not scattered through the pipeline: calibrating a
scanner against real classroom lighting means changing numbers in one file and
re-running the fixture suite, not hunting for constants.
"""

from __future__ import annotations

from functools import lru_cache
import os
from pathlib import Path
import sys

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# apps/api/samajh_api/core/config.py -> repository root
REPO_ROOT = Path(__file__).resolve().parents[4]


def default_data_dir() -> Path:
    """Return the platform-native per-user data directory.

    Runtime databases and student images must not live in a Git checkout. The
    environment can still override this with ``SAMAJH_DATA_DIR`` for tests,
    backups, and managed installations.
    """
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
        return base / "Samajh"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Samajh"
    base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    return base / "samajh"


class Settings(BaseSettings):
    """Runtime settings, overridable through the environment or ``.env``."""

    model_config = SettingsConfigDict(
        env_file=(REPO_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # --- AI provider ----------------------------------------------------
    samajh_ai_provider: str = Field(
        default="ollama",
        description="One of: ollama, mock, manual.",
    )
    ollama_base_url: str = "http://localhost:11434"
    ollama_model: str = "qwen3-vl:8b"
    ollama_timeout_seconds: int = 120
    ollama_keep_alive: str = "10m"

    # Sequential by default. A 16 GB M4 Air running an 8B vision model has no
    # headroom for parallel image requests; raising this without measuring
    # causes swap thrash that looks like a hang to the teacher.
    samajh_ai_max_concurrency: int = 1

    # Below this combined confidence a result is never shown as a conclusion;
    # it goes to the teacher review queue instead. The PRD fixes this at 0.85.
    samajh_confidence_threshold: float = 0.85

    # --- Storage --------------------------------------------------------
    samajh_data_dir: Path = Field(default_factory=default_data_dir)
    samajh_database_url: str = ""

    # PRD requirement: uploaded student work is purged after 30 days.
    samajh_image_retention_days: int = 30

    # --- Upload validation ----------------------------------------------
    samajh_max_upload_bytes: int = 12 * 1024 * 1024
    samajh_allowed_upload_types: tuple[str, ...] = (
        "image/jpeg",
        "image/png",
        "image/webp",
    )
    # Decoding limits complement the byte limit. A highly-compressed image can
    # still expand into enough pixels to exhaust a small laptop.
    samajh_max_image_pixels: int = 40_000_000
    samajh_min_image_dimension: int = 320

    # Backend duplicate detection hashes the corrected QR region. This mirrors
    # D-014, but is intentionally authoritative even when a browser does its
    # own best-effort duplicate suppression.
    samajh_duplicate_hamming_max: int = 8

    # --- Development ----------------------------------------------------
    samajh_debug: bool = False

    # --- Local authentication -------------------------------------------
    samajh_session_cookie_name: str = "samajh_session"
    samajh_session_hours: int = 12
    # Set true behind trusted HTTPS. Local HTTP development must leave this
    # false or browsers will correctly refuse to return the cookie.
    samajh_secure_cookies: bool = False
    # Random per-launch identifier used only to prove PID-file ownership to
    # the stop controller. It is not an authentication credential.
    samajh_instance_id: str = ""
    # Populated by the production launcher. A configured HTTPS URL takes
    # precedence over the automatically detected private-LAN HTTP fallback.
    samajh_scanner_base_url: str = ""
    samajh_web_port: int = 3000

    @property
    def database_url(self) -> str:
        """SQLite URL, defaulting to the platform-native application folder."""
        if self.samajh_database_url:
            return self.samajh_database_url
        return f"sqlite:///{self.samajh_data_dir / 'samajh.db'}"

    @property
    def uploads_dir(self) -> Path:
        return self.samajh_data_dir / "uploads"

    @property
    def corrected_dir(self) -> Path:
        return self.samajh_data_dir / "corrected"

    @property
    def evidence_dir(self) -> Path:
        return self.samajh_data_dir / "evidence"

    @property
    def batches_dir(self) -> Path:
        return self.samajh_data_dir / "batches"

    @property
    def demo_dir(self) -> Path:
        return self.samajh_data_dir / "demo"

    def ensure_directories(self) -> None:
        """Create the storage tree. Safe to call repeatedly."""
        for directory in (
            self.samajh_data_dir,
            self.uploads_dir,
            self.corrected_dir,
            self.evidence_dir,
            self.batches_dir,
            self.demo_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    """Memoised settings instance used across the app."""
    return Settings()
