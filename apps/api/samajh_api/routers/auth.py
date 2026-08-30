"""Authentication endpoints shared by teachers and administrators."""

from __future__ import annotations

from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlmodel import Session, select

from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.models.entities import LoginSession, Teacher, UserAccount, utcnow
from samajh_api.services import auth

router = APIRouter(prefix="/auth", tags=["authentication"])


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=12, max_length=256)


def account_payload(user: UserAccount, db: Session) -> dict:
    teacher = db.get(Teacher, user.teacher_id) if user.teacher_id else None
    return {
        "id": user.id,
        "username": user.username,
        "role": user.role.value,
        "display_name": teacher.display_name if teacher else user.username,
        "school_name": teacher.school_name if teacher else None,
        "preferred_language": teacher.preferred_language if teacher else "en",
        "teacher_id": user.teacher_id,
        "must_change_password": user.must_change_password,
    }


@router.post("/login")
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict:
    username = auth.normalize_username(payload.username)
    user = db.exec(select(UserAccount).where(UserAccount.username == username)).first()
    if user is None or not user.is_active or not auth.verify_password(user.password_hash, payload.password):
        auth.audit(
            db,
            "login_failed",
            target_type="account",
            detail={"username": username},
            ip_address=request.client.host if request.client else None,
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password.")

    token, login_session = auth.create_login_session(db, user, settings)
    user.last_login_at = utcnow()
    db.add(user)
    db.commit()
    auth.audit(
        db,
        "login_succeeded",
        actor_user_id=user.id,
        target_type="login_session",
        target_id=str(login_session.id),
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
    return account_payload(user, db)


@router.get("/me")
def me(user: UserAccount = Depends(auth.current_user), db: Session = Depends(get_session)) -> dict:
    return account_payload(user, db)


@router.post("/logout", status_code=204)
def logout(
    request: Request,
    response: Response,
    user: UserAccount = Depends(auth.current_user),
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> Response:
    token = request.cookies.get(settings.samajh_session_cookie_name)
    if token:
        record = db.exec(select(LoginSession).where(LoginSession.token_hash == auth.token_digest(token))).first()
        if record:
            db.delete(record)
            db.commit()
    auth.audit(db, "logout", actor_user_id=user.id, target_type="account", target_id=str(user.id))
    response.delete_cookie(settings.samajh_session_cookie_name, path="/", samesite="lax")
    response.status_code = 204
    return response


@router.post("/change-password")
def change_password(
    payload: PasswordChangeRequest,
    request: Request,
    user: UserAccount = Depends(auth.current_user),
    db: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict:
    if not auth.verify_password(user.password_hash, payload.current_password):
        raise HTTPException(status_code=400, detail="Current password is incorrect.")
    user.password_hash = auth.hash_password(payload.new_password)
    user.must_change_password = False
    user.updated_at = utcnow()
    db.add(user)
    current_token = request.cookies.get(settings.samajh_session_cookie_name)
    current_hash = auth.token_digest(current_token) if current_token else None
    for login in db.exec(select(LoginSession).where(LoginSession.user_id == user.id)).all():
        if login.token_hash != current_hash:
            db.delete(login)
    db.commit()
    auth.audit(db, "password_changed", actor_user_id=user.id, target_type="account", target_id=str(user.id))
    return account_payload(user, db)
