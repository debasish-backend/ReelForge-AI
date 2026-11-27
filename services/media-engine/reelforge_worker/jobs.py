"""Single-render job ownership, cancellation and atomic status snapshots."""

from __future__ import annotations

import os
import hashlib
import json
import threading
from uuid import UUID, uuid4

from .models import RenderJobStatus, RenderRequest
from .paths import storage_root
from .renderer import RenderError, render
from .reliability import cleanup_stale_worker_files, log_event


class JobConflict(RuntimeError):
    pass


class JobNotFound(RuntimeError):
    pass


class IdempotencyConflict(RuntimeError):
    pass


class JobManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._active: UUID | None = None
        self._statuses: dict[UUID, RenderJobStatus] = {}
        self._cancel: dict[UUID, threading.Event] = {}

    def recover_interrupted(self) -> None:
        directory = storage_root() / "jobs"
        directory.mkdir(parents=True, exist_ok=True)
        with self._lock:
            for path in directory.glob("*.json"):
                try:
                    status = RenderJobStatus.model_validate_json(path.read_text(encoding="utf-8"))
                except (ValueError, OSError):
                    continue
                if status.status in ("PREPARING", "RENDERING", "VALIDATING"):
                    status = status.model_copy(
                        update={
                            "status": "FAILED",
                            "sequence": status.sequence + 1,
                            "error": {
                                "code": "WORKER_RESTARTED",
                                "message": "Worker restarted before this render completed",
                            },
                        }
                    )
                    self._write(status)
                self._statuses[status.jobId] = status
        removed = cleanup_stale_worker_files(directory.parent)
        if removed:
            log_event(20, "storage.cleanup", removed_entries=removed)

    def _write(self, status: RenderJobStatus) -> None:
        directory = storage_root() / "jobs"
        directory.mkdir(parents=True, exist_ok=True)
        destination = directory / f"{status.jobId}.json"
        temporary = destination.with_suffix(".tmp")
        temporary.write_text(status.model_dump_json(), encoding="utf-8")
        os.replace(temporary, destination)

    @staticmethod
    def _request_hash(request: RenderRequest) -> str:
        payload = json.dumps(
            request.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
        ).encode("utf-8")
        return hashlib.sha256(payload).hexdigest()

    def start(self, request: RenderRequest, job_id: UUID | None = None) -> RenderJobStatus:
        request_hash = self._request_hash(request)
        chosen = job_id or uuid4()
        with self._lock:
            existing = self._statuses.get(chosen)
            if existing is None:
                try:
                    existing = self.get(chosen)
                except JobNotFound:
                    existing = None
            if existing is not None:
                if existing.requestHash == request_hash:
                    return existing
                raise IdempotencyConflict("Attempt ID was already used for a different request")
            if self._active is not None:
                current = self.get(self._active)
                if current.status in ("PREPARING", "RENDERING", "VALIDATING"):
                    raise JobConflict("One render is already active")
            output = storage_root() / "exports" / f"{chosen}.mp4"
            workdir = storage_root() / "temp" / str(chosen)
            if output.exists() or workdir.exists():
                raise IdempotencyConflict("Attempt output already exists without a durable status")
            status = RenderJobStatus(
                jobId=chosen,
                requestHash=request_hash,
                status="PREPARING",
                progress=0.0,
                sequence=0,
            )
            self._statuses[chosen] = status
            cancellation = threading.Event()
            self._cancel[chosen] = cancellation
            self._active = chosen
            self._write(status)
        thread = threading.Thread(
            target=self._run, args=(chosen, request, cancellation), daemon=True
        )
        thread.start()
        return status

    def _run(self, job_id: UUID, request: RenderRequest, cancellation: threading.Event) -> None:
        def update(state: str, progress: float) -> None:
            with self._lock:
                current = self._statuses[job_id]
                updated = current.model_copy(
                    update={
                        "status": state,
                        "progress": progress,
                        "sequence": current.sequence + 1,
                    }
                )
                self._statuses[job_id] = updated
                self._write(updated)

        try:
            result = render(job_id, request, update, cancellation)
            with self._lock:
                current = self._statuses[job_id]
                completed = current.model_copy(
                    update={
                        "status": "COMPLETED",
                        "progress": 1.0,
                        "sequence": current.sequence + 1,
                        "output": str(result["relativePath"]),
                    }
                )
                self._statuses[job_id] = completed
                self._write(completed)
            log_event(20, "job.completed", job_id=str(job_id))
        except RenderError as error:
            with self._lock:
                current = self._statuses[job_id]
                state = "CANCELLED" if error.code == "CANCELLED" else "FAILED"
                failed = current.model_copy(
                    update={
                        "status": state,
                        "sequence": current.sequence + 1,
                        "error": {"code": error.code, "message": str(error)},
                    }
                )
                self._statuses[job_id] = failed
                self._write(failed)
            log_event(40, "job.failed", job_id=str(job_id), code=error.code)
        except Exception:
            with self._lock:
                current = self._statuses[job_id]
                failed = current.model_copy(
                    update={
                        "status": "FAILED",
                        "sequence": current.sequence + 1,
                        "error": {
                            "code": "RENDER_FAILED",
                            "message": "Render failed; inspect worker logs for details",
                        },
                    }
                )
                self._statuses[job_id] = failed
                self._write(failed)
            log_event(40, "job.failed", job_id=str(job_id), code="RENDER_FAILED")
        finally:
            with self._lock:
                if self._active == job_id:
                    self._active = None

    def get(self, job_id: UUID) -> RenderJobStatus:
        with self._lock:
            status = self._statuses.get(job_id)
            if status is not None:
                return status
            path = storage_root() / "jobs" / f"{job_id}.json"
            if path.is_file():
                try:
                    status = RenderJobStatus.model_validate_json(path.read_text(encoding="utf-8"))
                except (ValueError, OSError):
                    raise JobNotFound("Render job status is unavailable") from None
                self._statuses[job_id] = status
                return status
        raise JobNotFound("Render job was not found")

    def cancel(self, job_id: UUID) -> RenderJobStatus:
        with self._lock:
            status = self.get(job_id)
            if status.status not in ("PREPARING", "RENDERING", "VALIDATING"):
                return status
            event = self._cancel.get(job_id)
            if event is None:
                raise JobNotFound("Render job is not owned by this worker process")
            event.set()
            log_event(20, "job.cancel_requested", job_id=str(job_id))
            return status

    def active_job(self) -> UUID | None:
        with self._lock:
            return self._active


manager = JobManager()
