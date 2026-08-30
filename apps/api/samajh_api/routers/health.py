"""Public liveness and readiness probes used by the local launcher.

These endpoints intentionally contain no filesystem paths, credentials, or
classroom statistics. The richer operational pages remain authenticated.
"""

from __future__ import annotations

import shutil

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlmodel import Session

from samajh_api import __version__
from samajh_api.ai.base import AIProvider
from samajh_api.ai.factory import get_provider
from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session

router = APIRouter(prefix="/health", tags=["health"])


@router.get("/live")
def live(settings: Settings = Depends(get_settings)) -> dict:
    return {
        "status": "ok",
        "service": "samajh-api",
        "version": __version__,
        "instance_id": settings.samajh_instance_id,
    }


@router.get("/ready")
async def ready(
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
    provider: AIProvider = Depends(get_provider),
) -> dict:
    database_ok = True
    storage_ok = True
    try:
        db.exec(text("SELECT 1"))
    except Exception:
        database_ok = False

    settings.ensure_directories()
    probe = settings.samajh_data_dir / ".readiness-probe"
    try:
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
    except OSError:
        storage_ok = False

    try:
        ai = await provider.health_check()
        ai_payload = ai.model_dump(mode="json")
    except Exception:
        ai_payload = {
            "available": False,
            "real_ai": settings.samajh_ai_provider == "ollama",
            "model": settings.ollama_model,
            "message": "Local AI health check failed.",
        }

    ready_now = database_ok and storage_ok
    return {
        "ready": ready_now,
        "version": __version__,
        "components": {
            "api": {"status": "ok"},
            "database": {"status": "ok" if database_ok else "error"},
            "storage": {
                "status": "ok" if storage_ok else "error",
                "free_bytes": shutil.disk_usage(settings.samajh_data_dir).free,
            },
            "ollama": ai_payload,
        },
    }
