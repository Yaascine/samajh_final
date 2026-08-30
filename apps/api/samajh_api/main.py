"""FastAPI application entry point.

Run with::

    ./.venv/bin/python -m uvicorn samajh_api.main:app --reload --app-dir apps/api
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from samajh_api import __version__
from samajh_api.core.config import get_settings
from samajh_api.routers.admin import router as admin_router
from samajh_api.routers.api import router
from samajh_api.routers.auth import router as auth_router
from samajh_api.routers.health import router as health_router
from samajh_api.routers.setup import router as setup_router
from samajh_api.services.auth import authorize_api_path
from samajh_api.services.retention import purge_expired_images
from samajh_api.services.runtime_settings import apply_runtime_settings

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings = get_settings()
    settings.ensure_directories()
    apply_runtime_settings(settings)
    removed = purge_expired_images(settings)
    if removed:
        logger.info("Purged %s expired local image files", removed)
    yield


app = FastAPI(
    title="Samajh API",
    version=__version__,
    description=(
        "Classroom misconception radar for Grade 5 fractions. Runs entirely "
        "on the teacher's machine."
    ),
    lifespan=lifespan,
)

# The web app is served from a different port in development, and from a
# phone on the same network during camera testing.
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)(:\d+)?",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router)
app.include_router(health_router)
app.include_router(setup_router)
app.include_router(admin_router)
app.include_router(router, dependencies=[Depends(authorize_api_path)])


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    """Return a generic message; never leak a traceback or a server path.

    The detail a teacher sees must never contain filesystem layout or stack
    frames. The real error goes to the server log.
    """
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected error occurred. Please try again."},
    )
