"""Database engine and session management.

SQLite with one caveat worth stating: FastAPI serves requests on a threadpool,
so ``check_same_thread`` must be relaxed, and WAL journalling is enabled so a
background processing task writing results does not block the teacher's UI
reading them mid-scan.
"""

from __future__ import annotations

from collections.abc import Iterator

from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlmodel import Session, SQLModel, create_engine

from samajh_api.core.config import get_settings

# Imported for the side effect of registering tables on SQLModel.metadata.
from samajh_api.models import entities as _entities  # noqa: F401

_engine: Engine | None = None


def _configure_sqlite(dbapi_connection, _record) -> None:
    """Apply per-connection pragmas.

    WAL lets readers proceed while a writer holds the file, which is what
    allows scanning to continue while earlier tickets are still processing.
    Foreign keys are off by default in SQLite and must be enabled explicitly.
    """
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA synchronous=NORMAL")
    cursor.close()


def get_engine() -> Engine:
    """Return the process-wide engine, creating it on first use."""
    global _engine
    if _engine is None:
        settings = get_settings()
        settings.ensure_directories()
        url = settings.database_url
        connect_args = {"check_same_thread": False} if url.startswith("sqlite") else {}
        _engine = create_engine(url, connect_args=connect_args, echo=False)
        if url.startswith("sqlite"):
            event.listen(_engine, "connect", _configure_sqlite)
    return _engine


def create_all() -> None:
    """Create any missing tables.

    Alembic owns schema evolution; this exists for tests and first-run
    bootstrap where running a migration chain would be pure ceremony.
    """
    SQLModel.metadata.create_all(get_engine())


def get_session() -> Iterator[Session]:
    """FastAPI dependency yielding a request-scoped session."""
    with Session(get_engine()) as session:
        yield session


def reset_engine() -> None:
    """Drop the cached engine. Used by tests that repoint the database URL."""
    global _engine
    if _engine is not None:
        _engine.dispose()
    _engine = None
