#!/usr/bin/env python3
"""Upgrade Samajh's SQLite schema, including pre-Alembic installations.

Early development builds called ``SQLModel.create_all`` directly. Those
databases may contain the complete original schema but no Alembic revision marker.
This helper verifies that exact legacy table set before stamping it; unknown or
partial schemas are refused instead of being guessed at.
"""

from __future__ import annotations

import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "apps" / "api"))

from samajh_api.core.config import get_settings  # noqa: E402

INITIAL_REVISION = "cf2926626625"
HEAD_REVISION = "41bd2c82a401"
LEGACY_TABLES = {
    "teacher",
    "school_class",
    "class_session",
    "batch_capture",
    "generated_lesson",
    "ticket",
    "processing_event",
    "question_result",
    "teacher_override",
}


def _config() -> Config:
    config = Config(str(REPO_ROOT / "apps" / "api" / "alembic.ini"))
    config.set_main_option("script_location", str(REPO_ROOT / "apps" / "api" / "alembic"))
    return config


def main() -> None:
    settings = get_settings()
    settings.ensure_directories()
    engine = create_engine(settings.database_url)
    schema = inspect(engine)
    tables = set(schema.get_table_names())

    current: str | None = None
    if "alembic_version" in tables:
        with engine.connect() as connection:
            current = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one_or_none()

    if tables - {"alembic_version"} and current is None:
        missing = LEGACY_TABLES - tables
        if missing:
            names = ", ".join(sorted(missing))
            raise SystemExit(f"Refusing to stamp an unknown partial schema; missing tables: {names}")
        ticket_columns = {column["name"] for column in schema.get_columns("ticket")}
        revision = HEAD_REVISION if "client_capture_id" in ticket_columns else INITIAL_REVISION
        print(f"Verified legacy Samajh schema; stamping {revision} before upgrade.")
        command.stamp(_config(), revision)

    command.upgrade(_config(), "head")
    print(f"Database schema is at {HEAD_REVISION} (head).")


if __name__ == "__main__":
    main()
