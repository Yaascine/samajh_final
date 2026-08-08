from __future__ import annotations

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from samajh_api.core.config import Settings, get_settings
from samajh_api.core.db import get_session
from samajh_api.main import app
from samajh_api.models.entities import (
    AccountRole,
    AuditEvent,
    ClassSession,
    LoginSession,
    SchoolClass,
    Teacher,
    UserAccount,
    utcnow,
)
from samajh_api.services import auth


@pytest.fixture
def auth_app(tmp_path):
    app.dependency_overrides.pop(auth.current_user, None)
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    settings = Settings(
        samajh_database_url="sqlite://",
        samajh_data_dir=tmp_path,
        samajh_ai_provider="mock",
        samajh_session_hours=1,
    )

    def override_session():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_settings] = lambda: settings
    with Session(engine) as db:
        teacher = Teacher(display_name="Ayesha Khan", school_name="Local School")
        other_teacher = Teacher(display_name="Bilal Ahmed", school_name="Local School")
        db.add(teacher); db.add(other_teacher); db.commit(); db.refresh(teacher); db.refresh(other_teacher)
        db.add(UserAccount(username="ayesha", password_hash=auth.hash_password("teacher-pass-123"), role=AccountRole.TEACHER, teacher_id=teacher.id))
        db.add(UserAccount(username="admin", password_hash=auth.hash_password("admin-pass-12345"), role=AccountRole.ADMIN))
        other = UserAccount(username="bilal", password_hash=auth.hash_password("teacher-pass-456"), role=AccountRole.TEACHER, teacher_id=other_teacher.id)
        db.add(other); db.commit()
        foreign_class = SchoolClass(teacher_id=other_teacher.id, name="5-B")
        db.add(foreign_class); db.commit(); db.refresh(foreign_class)
        db.add(ClassSession(class_id=foreign_class.id)); db.commit()
    with TestClient(app) as client:
        yield client, engine, settings
    app.dependency_overrides.clear()


def login(client: TestClient, username: str, password: str):
    return client.post("/auth/login", json={"username": username, "password": password})


def test_password_hash_and_http_only_cookie(auth_app):
    client, engine, settings = auth_app
    response = login(client, "Ayesha", "teacher-pass-123")
    assert response.status_code == 200
    cookie = response.headers["set-cookie"]
    assert f"{settings.samajh_session_cookie_name}=" in cookie
    assert "HttpOnly" in cookie
    assert "SameSite=lax" in cookie
    assert "teacher-pass-123" not in cookie
    with Session(engine) as db:
        account = db.exec(select(UserAccount).where(UserAccount.username == "ayesha")).one()
        assert account.password_hash.startswith("$argon2")
        assert "teacher-pass-123" not in account.password_hash
        stored_session = db.exec(select(LoginSession)).one()
        assert stored_session.token_hash not in cookie
        assert db.exec(select(AuditEvent).where(AuditEvent.event_type == "login_succeeded")).first()


def test_login_failure_is_generic_and_audited(auth_app):
    client, engine, _ = auth_app
    response = login(client, "ayesha", "wrong-password")
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid username or password."
    with Session(engine) as db:
        assert db.exec(select(AuditEvent).where(AuditEvent.event_type == "login_failed")).first()


def test_logout_revokes_server_session(auth_app):
    client, engine, _ = auth_app
    assert login(client, "ayesha", "teacher-pass-123").status_code == 200
    assert client.get("/auth/me").status_code == 200
    assert client.post("/auth/logout").status_code == 204
    assert client.get("/auth/me").status_code == 401
    with Session(engine) as db:
        assert db.exec(select(LoginSession)).all() == []


def test_account_can_change_password_without_losing_current_session(auth_app):
    client, engine, _ = auth_app
    assert login(client, "ayesha", "teacher-pass-123").status_code == 200
    response = client.post("/auth/change-password", json={
        "current_password": "teacher-pass-123",
        "new_password": "replacement-pass-123",
    })
    assert response.status_code == 204
    assert client.get("/auth/me").status_code == 200
    with Session(engine) as db:
        account = db.exec(select(UserAccount).where(UserAccount.username == "ayesha")).one()
        assert auth.verify_password(account.password_hash, "replacement-pass-123")
        assert db.exec(select(AuditEvent).where(AuditEvent.event_type == "password_changed")).first()


def test_expired_session_has_clear_code(auth_app):
    client, engine, _ = auth_app
    assert login(client, "ayesha", "teacher-pass-123").status_code == 200
    with Session(engine) as db:
        record = db.exec(select(LoginSession)).one()
        record.expires_at = utcnow() - timedelta(seconds=1)
        db.add(record); db.commit()
    response = client.get("/auth/me")
    assert response.status_code == 401
    assert response.json()["detail"]["code"] == "session_expired"


def test_feature_routes_require_authentication(auth_app):
    client, _, _ = auth_app
    assert client.get("/sessions").status_code == 401
    assert client.post("/classes", json={"name": "5-A"}).status_code == 401


def test_teacher_cannot_access_admin_or_another_teachers_session(auth_app):
    client, _, _ = auth_app
    assert login(client, "ayesha", "teacher-pass-123").status_code == 200
    assert client.get("/admin/users").status_code == 403
    assert client.get("/sessions/1").status_code == 404


def test_admin_can_create_disable_and_reset_teacher(auth_app):
    client, engine, _ = auth_app
    assert login(client, "admin", "admin-pass-12345").status_code == 200
    created = client.post("/admin/users", json={
        "username": "new-teacher",
        "password": "new-teacher-pass",
        "display_name": "Sana Iqbal",
        "school_name": "Local School",
        "preferred_language": "ur",
    })
    assert created.status_code == 201
    user_id = created.json()["id"]
    assert client.patch(f"/admin/users/{user_id}", json={"is_active": False}).status_code == 200
    assert client.post(f"/admin/users/{user_id}/reset-password", json={"password": "reset-pass-1234"}).status_code == 204
    with Session(engine) as db:
        account = db.get(UserAccount, user_id)
        assert account and not account.is_active and account.must_change_password
        events = {row.event_type for row in db.exec(select(AuditEvent)).all()}
        assert {"account_created", "account_disabled", "password_reset"}.issubset(events)
