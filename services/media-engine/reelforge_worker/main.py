"""Authenticated internal HTTP surface for the local render worker."""

from __future__ import annotations

import hmac
import json
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator
from uuid import UUID

from fastapi import FastAPI, Header, HTTPException, Request, Response
from pydantic import ValidationError

from .jobs import IdempotencyConflict, JobConflict, JobNotFound, manager
from .audio_studio import SpeechRequest, VoiceError, discover_voices, synthesize
from .models import RenderJobStatus, RenderManifest, RenderRequest, validate_manifest
from .paths import resolve_storage_path
from .renderer import RenderError, text_shaping_ready
from .reliability import (
    cleanup_stale_worker_files,
    ffmpeg_diagnostics,
    storage_diagnostics,
)

logging.basicConfig(level=logging.INFO, format="%(message)s")


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    try:
        manager.recover_interrupted()
    except (OSError, ValueError):
        # Health stays useful when local storage has not been initialized yet.
        pass
    yield


app = FastAPI(title="ReelForge Media Engine", version="0.2.0", lifespan=lifespan)
__all__ = ["app", "resolve_storage_path"]


@app.get("/health")
def health() -> dict[str, str | bool]:
    font_path = Path(os.getenv("STORAGE_ROOT", "")) / "fonts" / "NotoSans-ReelForge.ttf"
    return {
        "status": "ok",
        "service": "worker",
        "rendererReady": font_path.is_file(),
        "textShapingReady": text_shaping_ready(),
    }


def require_internal_token(authorization: str | None) -> None:
    expected = os.getenv("INTERNAL_API_TOKEN", "")
    if (
        len(expected) < 32
        or not authorization
        or not hmac.compare_digest(authorization, f"Bearer {expected}")
    ):
        raise HTTPException(status_code=401, detail="Invalid internal token")


@app.post("/internal/manifest/validate", response_model=RenderManifest)
def validate_endpoint(
    value: dict[str, object], authorization: str | None = Header(default=None)
) -> RenderManifest:
    require_internal_token(authorization)
    try:
        return validate_manifest(value)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail=error.errors(include_input=False)) from error


@app.post("/internal/render", response_model=RenderJobStatus, status_code=202)
async def start_render(
    request: Request,
    authorization: str | None = Header(default=None),
    attempt_id: UUID | None = Header(default=None, alias="Idempotency-Key"),
) -> RenderJobStatus:
    require_internal_token(authorization)
    try:
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 2 * 1024 * 1024:
                raise HTTPException(
                    status_code=413,
                    detail={"code": "REQUEST_TOO_LARGE", "message": "Render request exceeds 2 MiB"},
                )
        try:
            json.loads(body)
        except json.JSONDecodeError as error:
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_JSON", "message": "Render request must be valid JSON"},
            ) from error
        render_request = RenderRequest.model_validate_json(bytes(body))
        return manager.start(render_request, job_id=attempt_id)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail=error.errors(include_input=False)) from error
    except JobConflict as error:
        raise HTTPException(
            status_code=409, detail={"code": "RENDER_BUSY", "message": str(error)}
        ) from error
    except IdempotencyConflict as error:
        raise HTTPException(
            status_code=409,
            detail={"code": "IDEMPOTENCY_CONFLICT", "message": str(error)},
        ) from error
    except (RenderError, ValueError) as error:
        code = error.code if isinstance(error, RenderError) else "INVALID_RENDER"
        raise HTTPException(
            status_code=422, detail={"code": code, "message": str(error)}
        ) from error


@app.get("/internal/render/{job_id}", response_model=RenderJobStatus)
def render_status(
    job_id: UUID, authorization: str | None = Header(default=None)
) -> RenderJobStatus:
    require_internal_token(authorization)
    try:
        return manager.get(job_id)
    except JobNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.post("/internal/render/{job_id}/cancel", response_model=RenderJobStatus)
def cancel_render(
    job_id: UUID, authorization: str | None = Header(default=None)
) -> RenderJobStatus:
    require_internal_token(authorization)
    try:
        return manager.cancel(job_id)
    except JobNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.get("/internal/diagnostics")
def diagnostics(authorization: str | None = Header(default=None)) -> dict[str, object]:
    require_internal_token(authorization)
    root = Path(os.getenv("STORAGE_ROOT", ""))
    return {
        "ffmpeg": ffmpeg_diagnostics(),
        "textShapingReady": text_shaping_ready(),
        "renderConcurrency": 1,
        "encoderThreads": 2,
        "filterThreads": 2,
        "storage": storage_diagnostics(root),
        "activeRender": manager.active_job() is not None,
    }


@app.post("/internal/maintenance/cleanup")
def cleanup(authorization: str | None = Header(default=None)) -> dict[str, int]:
    require_internal_token(authorization)
    root = Path(os.getenv("STORAGE_ROOT", ""))
    removed = cleanup_stale_worker_files(root, active_job=manager.active_job())
    return {"removedEntries": removed}


@app.get("/internal/audio/voices")
def audio_voices(
    language: str | None = None,
    authorization: str | None = Header(default=None),
) -> dict[str, object]:
    require_internal_token(authorization)
    return discover_voices(language)


@app.post("/internal/audio/speech")
async def audio_speech(
    request: Request,
    authorization: str | None = Header(default=None),
) -> Response:
    require_internal_token(authorization)
    if (
        request.headers.get("content-length", "0").isdigit()
        and int(request.headers["content-length"]) > 8_192
    ):
        raise HTTPException(
            status_code=413,
            detail={
                "code": "TTS_REQUEST_TOO_LARGE",
                "message": "Narration request exceeds 8 KiB",
            },
        )
    try:
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 8_192:
                raise HTTPException(
                    status_code=413,
                    detail={
                        "code": "TTS_REQUEST_TOO_LARGE",
                        "message": "Narration request exceeds 8 KiB",
                    },
                )
        value = SpeechRequest.model_validate_json(bytes(body), strict=True)
        wav = synthesize(value)
    except ValidationError as error:
        raise HTTPException(
            status_code=422,
            detail={"code": "TTS_REQUEST_INVALID", "message": "Narration settings are invalid"},
        ) from error
    except VoiceError as error:
        raise HTTPException(
            status_code=error.status,
            detail={"code": error.code, "message": str(error)},
        ) from error
    return Response(
        content=wav,
        media_type="audio/wav",
        headers={"Cache-Control": "no-store"},
    )
