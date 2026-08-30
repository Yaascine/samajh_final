"""Local administrator APIs for accounts, jobs, health, and runtime controls."""

from __future__ import annotations

import shutil
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, text
from sqlmodel import Session, select

from samajh_api.ai.base import AIProvider
from samajh_api import __version__
from samajh_api.ai.factory import get_provider
from samajh_api.ai.factory import reset_provider
from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.models.entities import (
    AccountRole,
    AuditEvent,
    ClassSession,
    LoginSession,
    ProcessingEvent,
    ProcessingStatus,
    SchoolClass,
    SystemSetting,
    Teacher,
    Ticket,
    UserAccount,
    utcnow,
)
from samajh_api.services import auth
from samajh_api.services import processing
from samajh_api.services import demo

router = APIRouter(prefix="/admin", tags=["administration"])


class UserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=80)
    password: str = Field(min_length=12, max_length=256)
    display_name: str = Field(min_length=1, max_length=120)
    school_name: str | None = Field(default=None, max_length=160)
    preferred_language: str = Field(default="en", pattern="^(en|ur)$")


class UserUpdate(BaseModel):
    is_active: bool


class PasswordReset(BaseModel):
    password: str = Field(min_length=12, max_length=256)


class SystemUpdate(BaseModel):
    ollama_model: str | None = Field(default=None, min_length=1, max_length=120)
    queue_concurrency: int | None = Field(default=None, ge=1, le=4)
    retention_days: int | None = Field(default=None, ge=1, le=365)


class DemoReset(BaseModel):
    confirmation: str = Field(pattern="^RESET DEMO DATA$")


def _account_row(db: Session, account: UserAccount) -> dict:
    teacher = db.get(Teacher, account.teacher_id) if account.teacher_id else None
    return {
        "id": account.id,
        "username": account.username,
        "role": account.role.value,
        "display_name": teacher.display_name if teacher else account.username,
        "school_name": teacher.school_name if teacher else None,
        "preferred_language": teacher.preferred_language if teacher else "en",
        "is_active": account.is_active,
        "must_change_password": account.must_change_password,
        "last_login_at": account.last_login_at,
        "created_at": account.created_at,
    }


def _directory_bytes(root: Path) -> int:
    total = 0
    if root.exists():
        for item in root.rglob("*"):
            if item.is_file() and not item.is_symlink():
                try:
                    total += item.stat().st_size
                except OSError:
                    pass
    return total


@router.get("/summary")
async def summary(
    user: UserAccount = Depends(auth.require_admin),
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
    provider: AIProvider = Depends(get_provider),
) -> dict:
    del user
    ai = await provider.health_check()
    db.exec(text("SELECT 1"))
    usage = shutil.disk_usage(settings.samajh_data_dir)
    return {
        "total_teachers": db.exec(select(func.count(UserAccount.id)).where(UserAccount.role == AccountRole.TEACHER)).one(),
        "sessions": db.exec(select(func.count(ClassSession.id))).one(),
        "uploaded_tickets": db.exec(select(func.count(Ticket.id))).one(),
        "processing_failures": db.exec(select(func.count(Ticket.id)).where(Ticket.processing_status == ProcessingStatus.FAILED)).one(),
        "storage_bytes": _directory_bytes(settings.samajh_data_dir),
        "storage_free_bytes": usage.free,
        "ollama": ai.model_dump(mode="json"),
        "api_health": "ok",
        "database_health": "ok",
        "recent_events": [
            {"id": event.id, "event_type": event.event_type, "detail": event.detail_json, "created_at": event.created_at}
            for event in db.exec(select(AuditEvent).order_by(AuditEvent.created_at.desc()).limit(12)).all()
        ],
    }


@router.get("/users")
def users(_: UserAccount = Depends(auth.require_admin), db: Session = Depends(get_session)) -> list[dict]:
    return [_account_row(db, row) for row in db.exec(select(UserAccount).order_by(UserAccount.created_at.desc())).all()]


@router.post("/users", status_code=status.HTTP_201_CREATED)
def create_user(
    payload: UserCreate,
    request: Request,
    admin: UserAccount = Depends(auth.require_admin),
    db: Session = Depends(get_session),
) -> dict:
    username = auth.normalize_username(payload.username)
    if db.exec(select(UserAccount).where(UserAccount.username == username)).first():
        raise HTTPException(status_code=409, detail="That username already exists.")
    teacher = Teacher(
        display_name=payload.display_name.strip(),
        school_name=payload.school_name.strip() if payload.school_name else None,
        preferred_language=payload.preferred_language,
    )
    db.add(teacher)
    db.commit()
    db.refresh(teacher)
    account = UserAccount(
        username=username,
        password_hash=auth.hash_password(payload.password),
        role=AccountRole.TEACHER,
        teacher_id=teacher.id,
        must_change_password=True,
    )
    db.add(account)
    db.commit()
    db.refresh(account)
    auth.audit(
        db,
        "account_created",
        actor_user_id=admin.id,
        target_type="account",
        target_id=str(account.id),
        detail={"role": "teacher"},
        ip_address=request.client.host if request.client else None,
    )
    return _account_row(db, account)


@router.patch("/users/{user_id}")
def update_user(
    user_id: int,
    payload: UserUpdate,
    admin: UserAccount = Depends(auth.require_admin),
    db: Session = Depends(get_session),
) -> dict:
    target = db.get(UserAccount, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="Account not found.")
    if target.id == admin.id and not payload.is_active:
        raise HTTPException(status_code=409, detail="You cannot disable your own account.")
    target.is_active = payload.is_active
    target.updated_at = utcnow()
    db.add(target)
    if not payload.is_active:
        for login in db.exec(select(LoginSession).where(LoginSession.user_id == target.id)).all():
            db.delete(login)
    db.commit()
    auth.audit(db, "account_enabled" if payload.is_active else "account_disabled", actor_user_id=admin.id, target_type="account", target_id=str(target.id))
    return _account_row(db, target)


@router.post("/users/{user_id}/reset-password")
def reset_password(
    user_id: int,
    payload: PasswordReset,
    admin: UserAccount = Depends(auth.require_admin),
    db: Session = Depends(get_session),
) -> dict:
    target = db.get(UserAccount, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="Account not found.")
    target.password_hash = auth.hash_password(payload.password)
    target.must_change_password = True
    target.updated_at = utcnow()
    db.add(target)
    for login in db.exec(select(LoginSession).where(LoginSession.user_id == target.id)).all():
        db.delete(login)
    db.commit()
    auth.audit(db, "password_reset", actor_user_id=admin.id, target_type="account", target_id=str(target.id))
    return {"updated": True}


@router.get("/jobs")
def jobs(_: UserAccount = Depends(auth.require_admin), db: Session = Depends(get_session)) -> list[dict]:
    events = db.exec(select(ProcessingEvent).order_by(ProcessingEvent.created_at.desc()).limit(200)).all()
    return [
        {
            "id": event.id,
            "ticket_id": event.ticket_id,
            "stage": event.stage,
            "status": event.status,
            "message": event.message,
            "metadata": event.metadata_json,
            "created_at": event.created_at,
        }
        for event in events
    ]


@router.post("/jobs/{ticket_id}/retry")
async def retry_job(
    ticket_id: int,
    admin: UserAccount = Depends(auth.require_admin),
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
    provider: AIProvider = Depends(get_provider),
) -> dict:
    ticket = db.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    if ticket.processing_status != ProcessingStatus.FAILED:
        raise HTTPException(status_code=409, detail="Only failed jobs can be retried.")
    ticket.processing_status = ProcessingStatus.RECEIVED
    db.add(ticket)
    db.commit()
    try:
        await processing.process_received_ticket(db, provider, ticket, settings)
    except processing.TicketProcessingError as exc:
        raise HTTPException(status_code=exc.http_status, detail=exc.safe_message) from exc
    auth.audit(db, "processing_job_retried", actor_user_id=admin.id, target_type="ticket", target_id=str(ticket.id))
    return {"ticket_id": ticket.id, "status": ticket.processing_status.value}


def _stored_setting(db: Session, key: str, fallback: str) -> str:
    row = db.get(SystemSetting, key)
    return row.value if row else fallback


@router.get("/system")
async def system(
    _: UserAccount = Depends(auth.require_admin),
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
    provider: AIProvider = Depends(get_provider),
) -> dict:
    ai = await provider.health_check()
    usage = shutil.disk_usage(settings.samajh_data_dir)
    db.exec(text("SELECT 1"))
    return {
        "version": __version__,
        "ollama_model": _stored_setting(db, "ollama_model", settings.ollama_model),
        "queue_concurrency": int(_stored_setting(db, "queue_concurrency", str(settings.samajh_ai_max_concurrency))),
        "retention_days": int(_stored_setting(db, "retention_days", str(settings.samajh_image_retention_days))),
        "storage_writable": bool(usage.free),
        "storage_free_bytes": usage.free,
        "ollama": ai.model_dump(mode="json"),
        "api_health": "ok",
        "database_health": "ok",
        "frontend_health": "running",
        "scanner_camera_ready": settings.samajh_scanner_base_url.startswith("https://"),
        "scanner_status": "trusted HTTPS" if settings.samajh_scanner_base_url.startswith("https://") else "LAN upload ready; live camera needs HTTPS",
    }


@router.patch("/system")
def update_system(
    payload: SystemUpdate,
    admin: UserAccount = Depends(auth.require_admin),
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict:
    values = {
        "ollama_model": payload.ollama_model,
        "queue_concurrency": payload.queue_concurrency,
        "retention_days": payload.retention_days,
    }
    for key, value in values.items():
        if value is None:
            continue
        row = db.get(SystemSetting, key) or SystemSetting(key=key, value=str(value))
        row.value = str(value)
        row.updated_by_user_id = admin.id
        row.updated_at = utcnow()
        db.add(row)
    db.commit()
    if payload.ollama_model is not None:
        settings.ollama_model = payload.ollama_model
    if payload.queue_concurrency is not None:
        settings.samajh_ai_max_concurrency = payload.queue_concurrency
    if payload.retention_days is not None:
        settings.samajh_image_retention_days = payload.retention_days
    if payload.ollama_model is not None or payload.queue_concurrency is not None:
        reset_provider()
    auth.audit(db, "system_settings_updated", actor_user_id=admin.id, target_type="system", detail={key: value for key, value in values.items() if value is not None})
    return {"updated": True}


@router.delete("/demo-data")
def reset_demo_data(
    payload: DemoReset,
    admin: UserAccount = Depends(auth.require_admin),
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict:
    del payload
    removed = demo.reset_demo_data(db, settings)
    auth.audit(
        db,
        "demo_data_reset",
        actor_user_id=admin.id,
        target_type="demo_data",
        detail=removed,
    )
    return removed
