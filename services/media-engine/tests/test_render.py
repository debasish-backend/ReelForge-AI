from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from uuid import uuid4

import pytest

from reelforge_worker.font_setup import build_font_bundle
from reelforge_worker.models import RenderRequest, validate_manifest
from reelforge_worker.renderer import RenderError, render, validate_output
from fastapi.testclient import TestClient
from reelforge_worker.jobs import IdempotencyConflict, JobManager
from reelforge_worker.main import app
from reelforge_worker.models import RenderJobStatus

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURE = json.loads((REPO_ROOT / "templates/sample-manifest.json").read_text(encoding="utf-8"))


def _setup_storage(monkeypatch: pytest.MonkeyPatch, root: Path) -> None:
    for name in ("fonts", "assets", "jobs", "exports", "temp"):
        (root / name).mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("STORAGE_ROOT", str(root))
    bundle = build_font_bundle(REPO_ROOT)
    shutil.copy2(bundle, root / "fonts" / "NotoSans-ReelForge.ttf")


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="FFmpeg unavailable"
)
@pytest.mark.parametrize(
    "profile,expected_size", [("preview", (360, 640)), ("final", (1080, 1920))]
)
def test_render_full_fifteen_second_profiles_with_indic_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, profile: str, expected_size: tuple[int, int]
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    manifest = json.loads(json.dumps(FIXTURE))
    manifest["tracks"][0]["content"] = "नमस्ते / Hello\nଓଡ଼ିଆ ଭାଷା"
    manifest["tracks"][0]["position"] = {"x": 0.5, "y": 0.42}
    request = RenderRequest(manifest=validate_manifest(manifest), profile=profile)
    job_id = uuid4()
    seen: list[tuple[str, float]] = []
    result = render(
        job_id, request, lambda status, progress: seen.append((status, progress)), threading.Event()
    )
    output = storage / result["relativePath"]
    assert output.is_file()
    metadata = validate_output(output, *expected_size, 30, 450, False)
    assert metadata["codec"] == "h264"
    assert metadata["durationSeconds"] == pytest.approx(15, abs=1 / 30)
    assert any(state == "RENDERING" and value > 0.05 for state, value in seen)


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="FFmpeg unavailable"
)
def test_optional_audio_is_mixed_as_aac(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    audio = storage / "assets" / "tone.wav"
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=4",
            "-y",
            str(audio),
        ],
        check=True,
        capture_output=True,
        timeout=30,
    )
    audio_id = uuid4()
    manifest = json.loads(json.dumps(FIXTURE))
    manifest["composition"]["durationFrames"] = 120
    manifest["tracks"][0]["durationFrames"] = 120
    manifest["tracks"].append(
        {
            "id": str(uuid4()),
            "type": "audio",
            "zIndex": 2,
            "startFrame": 0,
            "durationFrames": 120,
            "assetId": str(audio_id),
            "sourceStartFrame": 0,
            "gain": 0.5,
            "fadeInFrames": 10,
            "fadeOutFrames": 10,
        }
    )
    reference = {
        "relativePath": "assets/tone.wav",
        "sha256": hashlib.sha256(audio.read_bytes()).hexdigest(),
    }
    request = RenderRequest(
        manifest=validate_manifest(manifest), resolvedAssets={audio_id: reference}
    )
    result = render(uuid4(), request, lambda _state, _progress: None, threading.Event())
    output = storage / result["relativePath"]
    metadata = validate_output(output, 360, 640, 30, 120, True)
    assert metadata["audioCodec"] == "aac"


def test_missing_resolved_asset_fails_clearly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    manifest = json.loads(json.dumps(FIXTURE))
    asset_id = uuid4()
    manifest["tracks"].append(
        {
            "id": str(uuid4()),
            "type": "video",
            "zIndex": 0,
            "startFrame": 0,
            "durationFrames": 450,
            "assetId": str(asset_id),
            "sourceStartFrame": 0,
            "fit": "cover",
            "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0},
            "effects": [],
        }
    )
    request = RenderRequest(manifest=validate_manifest(manifest))
    with pytest.raises(RenderError, match="missing from the resolved render snapshot") as error:
        render(uuid4(), request, lambda _status, _progress: None, threading.Event())
    assert error.value.code == "ASSET_INVALID"


def test_asset_path_blocks_absolute_drive_and_traversal(tmp_path: Path) -> None:
    from reelforge_worker.paths import resolve_storage_path

    for value in ("../secret", "C:\\Windows\\secret", "\\\\server\\share\\file", "/etc/passwd"):
        with pytest.raises(ValueError):
            resolve_storage_path(tmp_path, value)


def test_worker_restart_recovers_attempt_without_restarting_render(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    request = _short_request()
    attempt_id = uuid4()
    first_process = JobManager()
    first_process._write(
        RenderJobStatus(
            jobId=attempt_id,
            requestHash=first_process._request_hash(request),
            status="RENDERING",
            progress=0.42,
            sequence=8,
        )
    )

    restarted_process = JobManager()
    restarted_process.recover_interrupted()
    recovered = restarted_process.get(attempt_id)

    assert recovered.status == "FAILED"
    assert recovered.error is not None
    assert recovered.error["code"] == "WORKER_RESTARTED"
    assert recovered.sequence == 9
    assert restarted_process.start(request, job_id=attempt_id) == recovered
    with pytest.raises(IdempotencyConflict):
        restarted_process.start(
            request.model_copy(update={"profile": "final"}), job_id=attempt_id
        )


def _short_request(profile: str = "preview") -> RenderRequest:
    manifest = json.loads(json.dumps(FIXTURE))
    manifest["composition"]["durationFrames"] = 120
    text = manifest["tracks"][0]
    text["durationFrames"] = 120
    text["animation"] = "pop"
    text["content"] = "नमस्ते / ଓଡ଼ିଆ"
    return RenderRequest(manifest=validate_manifest(manifest), profile=profile)


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="FFmpeg unavailable"
)
def test_worker_cli_renders_json_stdin_request(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    job_id = uuid4()
    process = subprocess.run(
        [sys.executable, "-m", "reelforge_worker.cli", "render", "--job-id", str(job_id)],
        input=_short_request().model_dump_json().encode("utf-8"),
        capture_output=True,
        timeout=90,
        cwd=REPO_ROOT / "services" / "media-engine",
        env=os.environ.copy(),
    )
    assert process.returncode == 0, process.stderr.decode("utf-8", errors="replace")
    result = json.loads(process.stdout.decode("utf-8"))
    assert result["status"] == "COMPLETED"
    assert (storage / result["relativePath"]).is_file()


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="FFmpeg unavailable"
)
def test_authenticated_render_endpoint_runs_and_reports_progress(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    token = "r" * 48
    monkeypatch.setenv("INTERNAL_API_TOKEN", token)
    attempt_id = uuid4()
    headers = {
        "Authorization": f"Bearer {token}",
        "Idempotency-Key": str(attempt_id),
    }
    request = _short_request()
    job_id: str
    with TestClient(app) as client:
        unauthorized = client.post("/internal/render", json=request.model_dump(mode="json"))
        assert unauthorized.status_code == 401
        oversized = client.post(
            "/internal/render", content=b" " * (2 * 1024 * 1024 + 1), headers=headers
        )
        assert oversized.status_code == 413
        invalid_json = client.post("/internal/render", content=b"{", headers=headers)
        assert invalid_json.status_code == 400
        response = client.post(
            "/internal/render", json=request.model_dump(mode="json"), headers=headers
        )
        assert response.status_code == 202, response.text
        job_id = response.json()["jobId"]
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            status = client.get(f"/internal/render/{job_id}", headers=headers)
            assert status.status_code == 200
            if status.json()["status"] in ("COMPLETED", "FAILED", "CANCELLED"):
                break
            time.sleep(0.1)
        assert status.json()["status"] == "COMPLETED", status.text
        assert status.json()["progress"] == 1
        assert (storage / "jobs" / f"{job_id}.json").is_file()
        duplicate = client.post(
            "/internal/render", json=request.model_dump(mode="json"), headers=headers
        )
        assert duplicate.status_code == 202
        assert duplicate.json()["jobId"] == str(attempt_id)
        assert duplicate.json()["status"] == "COMPLETED"
        conflict = client.post(
            "/internal/render",
            json=request.model_copy(update={"profile": "final"}).model_dump(mode="json"),
            headers=headers,
        )
        assert conflict.status_code == 409
        assert conflict.json()["detail"]["code"] == "IDEMPOTENCY_CONFLICT"
        assert client.post(f"/internal/render/{job_id}/cancel", headers=headers).status_code == 200


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="FFmpeg unavailable"
)
def test_active_render_cancellation_terminates_owned_ffmpeg(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    request = _short_request(profile="final")
    job_id = uuid4()
    cancelled = threading.Event()
    rendering = threading.Event()
    outcomes: list[object] = []

    def work() -> None:
        try:
            outcomes.append(
                render(
                    job_id,
                    request,
                    lambda state, _progress: rendering.set() if state == "RENDERING" else None,
                    cancelled,
                )
            )
        except RenderError as error:
            outcomes.append(error)

    thread = threading.Thread(target=work)
    thread.start()
    assert rendering.wait(timeout=30)
    time.sleep(0.2)
    cancelled.set()
    thread.join(timeout=30)
    assert not thread.is_alive()
    assert outcomes and isinstance(outcomes[0], RenderError)
    assert outcomes[0].code == "CANCELLED"
    assert not (storage / "temp" / str(job_id)).exists()
    assert not (storage / "exports" / f".{job_id}.part.mp4").exists()
