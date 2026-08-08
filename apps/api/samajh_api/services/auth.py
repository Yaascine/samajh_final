"""Local account and opaque-cookie session primitives."""

from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime, timedelta, timezone

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import Depends, HTTPException, Request, status
from sqlmodel import Session, select

from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.models.entities import (
    AccountRole,
    AuditEvent,
    ClassSession,
    LoginSession,
    QuestionResult,
    SchoolClass,
    Ticket,
    UserAccount,
    utcnow,
)

_hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=2)


def normalize_username(value: str) -> str:
    return value.strip().casefold()


def hash_password(password: str) -> str:
    if len(password) < 12:
        raise ValueError("Password must be at least 12 characters.")
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (InvalidHashError, VerifyMismatchError):
        return False


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def create_login_session(db: Session, user: UserAccount, settings: Settings) -> tuple[str, LoginSession]:
    token = secrets.token_urlsafe(48)
    record = LoginSession(
        user_id=user.id,
        token_hash=token_digest(token),
        expires_at=utcnow() + timedelta(hours=settings.samajh_session_hours),
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return token, record


def audit(
    db: Session,
    event_type: str,
    *,
    actor_user_id: int | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    detail: dict | None = None,
    ip_address: str | None = None,
) -> None:
    db.add(AuditEvent(
        actor_user_id=actor_user_id,
        event_type=event_type,
        target_type=target_type,
        target_id=target_id,
        detail_json=detail or {},
        ip_address=ip_address,
    ))
    db.commit()


def current_user(
    request: Request,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> UserAccount:
    token = request.cookies.get(settings.samajh_session_cookie_name)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "not_authenticated", "message": "Sign in to continue."},
        )
    login = db.exec(
        select(LoginSession).where(LoginSession.token_hash == token_digest(token))
    ).first()
    if login is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "invalid_session", "message": "Your session is no longer valid."},
        )
    if aware(login.expires_at) <= utcnow():
        db.delete(login)
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "session_expired", "message": "Your session expired. Sign in again."},
        )
    user = db.get(UserAccount, login.user_id)
    if user is None or not user.is_active:
        db.delete(login)
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "account_unavailable", "message": "This account is unavailable."},
        )
    login.last_seen_at = utcnow()
    db.add(login)
    db.commit()
    return user


def require_admin(user: UserAccount = Depends(current_user)) -> UserAccount:
    if user.role.value != "admin":
        raise HTTPException(status_code=403, detail="Administrator access required.")
    return user


def authorize_api_path(
    request: Request,
    user: UserAccount = Depends(current_user),
    db: Session = Depends(get_session),
) -> UserAccount:
    """Reject cross-teacher ID access before legacy feature handlers run."""
    if user.role == AccountRole.ADMIN:
        return user
    if user.teacher_id is None:
        raise HTTPException(status_code=403, detail="Teacher profile required.")

    def class_owned(class_id: int) -> bool:
        school_class = db.get(SchoolClass, class_id)
        return school_class is not None and school_class.teacher_id == user.teacher_id

    allowed = True
    session_match = re.match(r"^/sessions/(\d+)", request.url.path)
    ticket_match = re.match(r"^/tickets/(\d+)", request.url.path)
    result_match = re.match(r"^/question-results/(\d+)", request.url.path)
    teacher_match = re.match(r"^/teachers/(\d+)", request.url.path)
    if session_match:
        record = db.get(ClassSession, int(session_match.group(1)))
        allowed = record is not None and class_owned(record.class_id)
    elif ticket_match:
        ticket = db.get(Ticket, int(ticket_match.group(1)))
        record = db.get(ClassSession, ticket.session_id) if ticket else None
        allowed = record is not None and class_owned(record.class_id)
    elif result_match:
        result = db.get(QuestionResult, int(result_match.group(1)))
        ticket = db.get(Ticket, result.ticket_id) if result else None
        record = db.get(ClassSession, ticket.session_id) if ticket else None
        allowed = record is not None and class_owned(record.class_id)
    elif teacher_match:
        allowed = int(teacher_match.group(1)) == user.teacher_id
    if not allowed:
        # Deliberately indistinguishable from an unknown resource.
        raise HTTPException(status_code=404, detail="Resource not found.")
    return user
