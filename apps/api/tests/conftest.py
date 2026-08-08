"""Shared pytest configuration for the Samajh backend suite."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from samajh_api.main import app  # noqa: E402
from samajh_api.models.entities import AccountRole, UserAccount  # noqa: E402
from samajh_api.services import auth  # noqa: E402


@pytest.fixture(autouse=True)
def authenticated_feature_api():
    """Keep legacy feature tests focused while auth has its own full tests."""
    account = UserAccount(
        id=1,
        username="test-teacher",
        password_hash="not-used-by-dependency-override",
        role=AccountRole.TEACHER,
        teacher_id=1,
    )
    app.dependency_overrides[auth.current_user] = lambda: account
    yield
    app.dependency_overrides.pop(auth.current_user, None)
