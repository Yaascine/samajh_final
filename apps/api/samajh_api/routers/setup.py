"""One-time browser bootstrap for the first local administrator."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.models.entities import AccountRole, SystemSetting, UserAccount
from samajh_api.routers.auth import account_payload
from samajh_api.services import auth

router = APIRouter(prefix="/setup", tags=["first-run setup"])
BOOTSTRAP_KEY = "initial_admin_created"


class InitialAdminCreate(BaseModel):
    username: str = Field(min_length=3, max_length=80)
    password: str = Field(min_length=12, max_length=256)


def _account_count(db: Session) -> int:
    return int(db.exec(select(func.count(UserAccount.id))).one())


@router.get("/status")
def setup_status(db: Session = Depends(get_session)) -> dict:
    return {"required": _account_count(db) == 0}


@router.post("/admin", status_code=status.HTTP_201_CREATED)
def create_initial_admin(
    payload: InitialAdminCreate,
    request: Request,
    response: Response,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict:
    if _account_count(db) != 0:
        raise HTTPException(status_code=409, detail="Initial setup is already complete.")

    username = auth.normalize_username(payload.username)
    try:
        password_hash = auth.hash_password(payload.password)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    account = UserAccount(
        username=username,
        password_hash=password_hash,
        role=AccountRole.ADMIN,
    )
    # The primary-key sentinel makes two simultaneous first-run requests safe:
    # one transaction wins and the other rolls back its account insert.
    db.add(SystemSetting(key=BOOTSTRAP_KEY, value="complete"))
    db.add(account)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="Initial setup is already complete.") from exc
    db.refresh(account)

    token, login_session = auth.create_login_session(db, account, settings)
    auth.audit(
        db,
        "initial_admin_created",
        actor_user_id=account.id,
        target_type="account",
        target_id=str(account.id),
        ip_address=request.client.host if request.client else None,
    )
    response.set_cookie(
        key=settings.samajh_session_cookie_name,
        value=token,
        max_age=settings.samajh_session_hours * 3600,
        httponly=True,
        secure=settings.samajh_secure_cookies,
        samesite="lax",
        path="/",
    )
    del login_session
    return account_payload(account, db)
