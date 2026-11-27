from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path
from uuid import uuid4

import pytest

from reelforge_worker.font_setup import build_font_bundle
from reelforge_worker.models import RenderRequest, validate_manifest
from reelforge_worker import renderer
from reelforge_worker.renderer import RenderError, render, validate_output
from reelforge_worker import reliability
from reelforge_worker.reliability import (
    choose_encoder,
    cleanup_stale_worker_files,
    encoder_capabilities,
    encoder_output_options,
)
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
    build_font_bundle(root)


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
    assert metadata["audioCodec"] is None
    assert metadata["durationSeconds"] == pytest.approx(15, abs=1 / 30)
    assert result["metrics"]["encoder"] == choose_encoder().name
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
    assert metadata["audioDurationSeconds"] == pytest.approx(4, abs=1 / 30)
    assert metadata["audioPeakDbfs"] <= 0


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None,
    reason="FFmpeg unavailable",
)
def test_music_loop_narration_ducking_and_limiter(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    music = storage / "assets" / "music.wav"
    narration = storage / "assets" / "narration.wav"
    for path, frequency in ((music, 440), (narration, 1000)):
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                f"sine=frequency={frequency}:duration=1",
                "-y",
                str(path),
            ],
            check=True,
            capture_output=True,
            timeout=30,
        )
    music_id, narration_id = uuid4(), uuid4()
    manifest = json.loads(json.dumps(FIXTURE))
    manifest["schemaVersion"] = 2
    manifest["composition"]["durationFrames"] = 120
    manifest["tracks"][0]["durationFrames"] = 120
    manifest["tracks"].append(
        {
            "id": str(uuid4()),
            "type": "audio",
            "zIndex": 3,
            "startFrame": 0,
            "durationFrames": 120,
            "assetId": str(music_id),
            "sourceStartFrame": 0,
            "gain": 4,
            "fadeInFrames": 0,
            "fadeOutFrames": 0,
            "loop": True,
            "role": "music",
            "ducking": True,
        }
    )
    manifest["tracks"].append(
        {
            "id": str(uuid4()),
            "type": "audio",
            "zIndex": 4,
            "startFrame": 0,
            "durationFrames": 120,
            "assetId": str(music_id),
            "sourceStartFrame": 0,
            "gain": 1,
            "fadeInFrames": 0,
            "fadeOutFrames": 0,
            "loop": True,
            "role": "music",
            "ducking": True,
        }
    )
    manifest["tracks"].append(
        {
            "id": str(uuid4()),
            "type": "audio",
            "zIndex": 5,
            "startFrame": 30,
            "durationFrames": 60,
            "assetId": str(narration_id),
            "sourceStartFrame": 0,
            "gain": 4,
            "fadeInFrames": 5,
            "fadeOutFrames": 5,
            "loop": False,
            "role": "narration",
            "ducking": False,
        }
    )
    resolved = {
        music_id: {
            "relativePath": "assets/music.wav",
            "sha256": hashlib.sha256(music.read_bytes()).hexdigest(),
        },
        narration_id: {
            "relativePath": "assets/narration.wav",
            "sha256": hashlib.sha256(narration.read_bytes()).hexdigest(),
        },
    }
    request = RenderRequest(manifest=validate_manifest(manifest), resolvedAssets=resolved)
    result = render(uuid4(), request, lambda _state, _value: None, threading.Event())
    output = storage / result["relativePath"]
    metadata = validate_output(output, 360, 640, 30, 120, True)
    assert metadata["audioDurationSeconds"] == pytest.approx(4, abs=1 / 30)
    assert metadata["audioPeakDbfs"] <= 0

    def tone_amplitude(start: float) -> float:
        decoded = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                str(start),
                "-t",
                "0.25",
                "-i",
                str(output),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "8000",
                "-f",
                "s16le",
                "pipe:1",
            ],
            check=True,
            capture_output=True,
            timeout=30,
        ).stdout
        samples = struct.unpack(f"<{len(decoded) // 2}h", decoded)
        cosine = sum(
            sample * math.cos(2 * math.pi * 440 * index / 8000)
            for index, sample in enumerate(samples)
        )
        sine = sum(
            sample * math.sin(2 * math.pi * 440 * index / 8000)
            for index, sample in enumerate(samples)
        )
        return 2 * math.hypot(cosine, sine) / (len(samples) * 32768)

    clear_music = tone_amplitude(0.2)
    ducked_music = tone_amplitude(1.2)
    assert ducked_music < clear_music * 0.6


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


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="FFmpeg unavailable"
)
def test_v2_cinematic_effects_and_grapheme_reveal_render(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    image = storage / "assets" / "generated.png"
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=160x284:r=1",
            "-frames:v",
            "1",
            "-y",
            str(image),
        ],
        check=True,
        capture_output=True,
        timeout=30,
    )
    image_id = uuid4()
    manifest = json.loads(json.dumps(FIXTURE))
    manifest["schemaVersion"] = 2
    manifest["composition"]["durationFrames"] = 120
    manifest["composition"]["backgroundColor"] = "#102030"
    manifest["tracks"][0]["durationFrames"] = 120
    manifest["tracks"][0]["content"] = "नमस्ते दुनिया\nଓଡ଼ିଆ ଭାଷା"
    manifest["tracks"][0]["animation"] = "line-reveal"
    manifest["tracks"].append(
        {
            "id": str(uuid4()),
            "type": "image",
            "zIndex": 0,
            "startFrame": 30,
            "durationFrames": 90,
            "assetId": str(image_id),
            "sourceStartFrame": 0,
            "fit": "cover",
            "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0},
            "effects": [
                {"type": "pan-zoom", "amount": 0.4},
                {"type": "vignette", "amount": 0.5},
                {"type": "fade", "amount": 0.5},
            ],
        }
    )
    request = RenderRequest(
        manifest=validate_manifest(manifest),
        resolvedAssets={
            image_id: {
                "relativePath": "assets/generated.png",
                "sha256": hashlib.sha256(image.read_bytes()).hexdigest(),
            }
        },
    )
    result = render(uuid4(), request, lambda _state, _value: None, threading.Event())
    assert (
        validate_output(storage / result["relativePath"], 360, 640, 30, 120, False)["frames"] == 120
    )
    manifest["schemaVersion"] = 1
    with pytest.raises(ValueError):
        validate_manifest(manifest)


def test_v2_effects_require_explicit_amounts() -> None:
    manifest = json.loads(json.dumps(FIXTURE))
    manifest["schemaVersion"] = 2
    manifest["tracks"].append(
        {
            "id": str(uuid4()),
            "type": "image",
            "zIndex": 1,
            "startFrame": 0,
            "durationFrames": 120,
            "assetId": str(uuid4()),
            "sourceStartFrame": 0,
            "fit": "cover",
            "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0},
            "effects": [{"type": "vignette"}],
        }
    )
    with pytest.raises(ValueError):
        validate_manifest(manifest)


def test_optional_piper_reports_unavailable_provider_and_clear_synthesis_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    monkeypatch.setenv("INTERNAL_API_TOKEN", "v" * 48)
    monkeypatch.setenv("PIPER_EXECUTABLE", str(tmp_path / "missing-piper.exe"))
    headers = {"Authorization": f"Bearer {'v' * 48}"}
    with TestClient(app) as client:
        unauthorized = client.get("/internal/audio/voices")
        assert unauthorized.status_code == 401
        voices = client.get("/internal/audio/voices?language=hi_IN", headers=headers)
        assert voices.status_code == 200
        assert voices.json()["available"] is False
        assert voices.json()["voices"] == []
        response = client.post(
            "/internal/audio/speech",
            json={"voiceId": "missing", "text": "नमस्ते", "language": "hi_IN"},
            headers=headers,
        )
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "TTS_UNAVAILABLE"
        assert "Piper is not installed" in response.json()["detail"]["message"]


def test_piper_voice_discovery_filters_declared_language_and_reports_license(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from reelforge_worker.audio_studio import discover_voices

    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    voices = storage / "voices"
    voices.mkdir()
    model = voices / "fixture-hi.onnx"
    model.write_bytes(b"test catalog model marker")
    model.with_suffix(".onnx.json").write_text(
        json.dumps(
            {"language": {"code": "hi_IN", "name_native": "Hindi"}, "license": "Fixture license"}
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("PIPER_EXECUTABLE", sys.executable)
    hindi = discover_voices("hi-IN")
    assert hindi["available"] is True
    assert hindi["voices"] == [
        {
            "id": "fixture-hi",
            "name": "Hindi",
            "languages": ["hi_IN"],
            "license": "Fixture license",
            "provider": "Piper",
        }
    ]
    assert discover_voices("or_IN")["voices"] == []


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
        restarted_process.start(request.model_copy(update={"profile": "final"}), job_id=attempt_id)


def _short_request(profile: str = "preview") -> RenderRequest:
    manifest = json.loads(json.dumps(FIXTURE))
    manifest["composition"]["durationFrames"] = 120
    text = manifest["tracks"][0]
    text["durationFrames"] = 120
    text["animation"] = "pop"
    text["content"] = "नमस्ते / ଓଡ଼ିଆ"
    return RenderRequest(manifest=validate_manifest(manifest), profile=profile)


def test_encoder_diagnostics_smoke_test_real_installed_encoders() -> None:
    encoder_capabilities.cache_clear()
    result = encoder_capabilities()
    assert result["available"] is True
    encoders = result["encoders"]
    assert isinstance(encoders, dict)
    selected = result["selected"]
    assert selected in ("h264_nvenc", "h264_qsv", "libx264")
    assert encoders[selected]["smokeTest"] is True


def test_encoder_selection_prefers_smoke_tested_nvenc(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        reliability,
        "encoder_capabilities",
        lambda: {
            "selected": "h264_nvenc",
            "fallbackReason": None,
        },
    )
    selected = choose_encoder()
    assert selected.name == "h264_nvenc"
    assert selected.fallback_reason is None


def test_encoder_selection_uses_next_smoke_tested_encoder_after_runtime_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        reliability,
        "encoder_capabilities",
        lambda: {
            "selected": "h264_nvenc",
            "fallbackReason": None,
            "encoders": {
                "h264_nvenc": {"listed": True, "smokeTest": True},
                "h264_qsv": {"listed": True, "smokeTest": True},
                "libx264": {"listed": True, "smokeTest": True},
            },
        },
    )
    selected = choose_encoder(("h264_nvenc",))
    assert selected.name == "h264_qsv"
    assert selected.fallback_reason == "h264_nvenc failed during rendering"
    cpu_fallback = choose_encoder(("h264_nvenc", "h264_qsv"))
    assert cpu_fallback.name == "libx264"
    assert cpu_fallback.fallback_reason == (
        "h264_nvenc failed during rendering; h264_qsv failed during rendering"
    )


def test_encoder_selection_falls_back_to_qsv_when_nvenc_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        reliability,
        "encoder_capabilities",
        lambda: {
            "selected": "h264_qsv",
            "fallbackReason": "h264_nvenc smoke test failed",
        },
    )
    selected = choose_encoder()
    assert selected.name == "h264_qsv"
    assert selected.fallback_reason == "h264_nvenc smoke test failed"


def test_encoder_selection_reports_cpu_fallback_when_hardware_is_unusable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        reliability,
        "encoder_capabilities",
        lambda: {
            "selected": "libx264",
            "fallbackReason": "h264_nvenc and h264_qsv smoke tests failed",
        },
    )
    selected = choose_encoder()
    assert selected.name == "libx264"
    assert selected.fallback_reason == "h264_nvenc and h264_qsv smoke tests failed"


def test_encoder_output_options_match_selected_hardware_encoder() -> None:
    assert encoder_output_options("h264_nvenc", "preview") == [
        "-preset",
        "p4",
        "-rc",
        "constqp",
        "-qp",
        "28",
    ]
    assert encoder_output_options("h264_nvenc", "final")[-1] == "24"
    assert encoder_output_options("libx264", "final") == [
        "-preset",
        "ultrafast",
        "-crf",
        "20",
    ]


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="FFmpeg unavailable"
)
def test_render_retries_on_cpu_after_hardware_encode_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    monkeypatch.setattr(
        reliability,
        "encoder_capabilities",
        lambda: {
            "selected": "h264_nvenc",
            "fallbackReason": None,
            "encoders": {
                "h264_nvenc": {"listed": True, "smokeTest": True},
                "h264_qsv": {"listed": True, "smokeTest": False},
                "libx264": {"listed": True, "smokeTest": True},
            },
        },
    )
    actual_options = renderer.encoder_output_options
    monkeypatch.setattr(
        renderer,
        "encoder_output_options",
        lambda encoder, profile: (
            ["-reelforge-intentional-invalid-option"]
            if encoder == "h264_nvenc"
            else actual_options(encoder, profile)
        ),
    )
    seen: list[tuple[str, float]] = []
    result = render(
        uuid4(),
        _short_request(),
        lambda state, value: seen.append((state, value)),
        threading.Event(),
    )
    output = storage / str(result["relativePath"])
    assert output.is_file()
    assert validate_output(output, 360, 640, 30, 120, False)["codec"] == "h264"
    assert result["metrics"]["encoder"] == "libx264"
    progress_values = [value for state, value in seen if state == "RENDERING"]
    assert progress_values == sorted(progress_values)


def test_missing_ffmpeg_reports_a_stable_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    encoder_capabilities.cache_clear()
    monkeypatch.setattr(renderer.shutil, "which", lambda _name: None)
    with pytest.raises(RenderError) as error:
        render(uuid4(), _short_request(), lambda _state, _value: None, threading.Event())
    assert error.value.code == "CODEC_MISSING"
    assert not list((storage / "temp").iterdir())
    encoder_capabilities.cache_clear()


def test_disk_guard_fails_before_creating_render_work(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    usage_type = type(shutil.disk_usage(storage))
    monkeypatch.setattr(
        renderer.shutil,
        "disk_usage",
        lambda _path: usage_type(total=100, used=99, free=1),
    )
    with pytest.raises(RenderError) as error:
        render(uuid4(), _short_request(), lambda _state, _value: None, threading.Event())
    assert error.value.code == "DISK_SPACE_LOW"
    assert not list((storage / "temp").iterdir())


def test_corrupt_video_is_rejected_after_checksum_match(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    _setup_storage(monkeypatch, storage)
    corrupt = storage / "assets" / "broken.mp4"
    corrupt.write_bytes(b"this is not a video container")
    asset_id = uuid4()
    manifest = {
        "schemaVersion": 1,
        "projectId": str(uuid4()),
        "composition": {"width": 360, "height": 640, "fps": 30, "durationFrames": 120},
        "tracks": [
            {
                "id": str(uuid4()),
                "type": "video",
                "zIndex": 0,
                "startFrame": 0,
                "durationFrames": 120,
                "assetId": str(asset_id),
                "sourceStartFrame": 0,
                "fit": "cover",
                "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0},
                "effects": [],
            }
        ],
        "export": {
            "format": "mp4",
            "videoCodec": "libx264",
            "pixelFormat": "yuv420p",
            "faststart": True,
        },
    }
    request = RenderRequest(
        manifest=validate_manifest(manifest),
        resolvedAssets={
            asset_id: {
                "relativePath": "assets/broken.mp4",
                "sha256": hashlib.sha256(corrupt.read_bytes()).hexdigest(),
            }
        },
    )
    with pytest.raises(RenderError) as error:
        render(uuid4(), request, lambda _state, _value: None, threading.Event())
    assert error.value.code == "ASSET_INVALID"


def test_cleanup_removes_only_old_uuid_scoped_render_files(tmp_path: Path) -> None:
    storage = tmp_path / "storage"
    for directory in ("temp", "exports"):
        (storage / directory).mkdir(parents=True)
    stale_id = uuid4()
    active_id = uuid4()
    stale_dir = storage / "temp" / str(stale_id)
    active_dir = storage / "temp" / str(active_id)
    stale_dir.mkdir()
    active_dir.mkdir()
    stale_part = storage / "exports" / f".{stale_id}.part.mp4"
    stale_part.write_bytes(b"partial")
    old_time = time.time() - 100
    os.utime(stale_dir, (old_time, old_time))
    os.utime(stale_part, (old_time, old_time))
    removed = cleanup_stale_worker_files(storage, older_than_seconds=10, active_job=active_id)
    assert removed == 2
    assert not stale_dir.exists()
    assert active_dir.exists()
    assert not stale_part.exists()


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
