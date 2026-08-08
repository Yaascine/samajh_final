"""Load administrator-controlled settings from the local database."""

from __future__ import annotations

import logging

from sqlalchemy.exc import OperationalError
from sqlmodel import Session, select

from samajh_api.core.config import Settings
from samajh_api.core.db import get_engine
from samajh_api.models.entities import SystemSetting

logger = logging.getLogger(__name__)


def apply_runtime_settings(settings: Settings) -> None:
    try:
        with Session(get_engine()) as db:
            values = {row.key: row.value for row in db.exec(select(SystemSetting)).all()}
    except OperationalError:
        logger.warning("Runtime settings table is unavailable; run scripts/migrate.py.")
        return
    if values.get("ollama_model"):
        settings.ollama_model = values["ollama_model"]
    if values.get("queue_concurrency"):
        settings.samajh_ai_max_concurrency = int(values["queue_concurrency"])
    if values.get("retention_days"):
        settings.samajh_image_retention_days = int(values["retention_days"])
