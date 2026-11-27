"""Operational checks for the local renderer; never returns paths or credentials."""

from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import tempfile
import time
from functools import lru_cache
from pathlib import Path
from uuid import UUID

logger = logging.getLogger("reelforge.worker")


def log_event(level: int, event: str, **fields: object) -> None:
    """Write one JSON event with an allowlisted set of non-secret operational fields."""
    payload = {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "level": logging.getLevelName(level).lower(),
        "service": "media-engine",
        "event": event,
        **fields,
    }
    logger.log(level, json.dumps(payload, ensure_ascii=False, separators=(",", ":")))


def _smoke_encoder(ffmpeg: str, encoder: str) -> tuple[bool, str | None]:
    """Run a bounded 2-frame encode to prove that an encoder can actually open."""
    try:
        with tempfile.TemporaryDirectory(prefix="reelforge-encoder-") as temporary:
            output = Path(temporary) / "smoke.mp4"
            result = subprocess.run(
                [
                    ffmpeg,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=64x64:rate=2",
                    "-frames:v",
                    "2",
                    "-pix_fmt",
                    "nv12" if encoder == "h264_qsv" else "yuv420p",
                    "-threads",
                    "1",
                    "-c:v",
                    encoder,
                    "-f",
                    "mp4",
                    "-y",
                    str(output),
                ],
                capture_output=True,
                text=True,
                timeout=12,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if result.returncode == 0 and output.is_file() and output.stat().st_size > 0:
                return True, None
            detail = result.stderr.strip().splitlines()
            # Do not return device or filesystem paths from FFmpeg diagnostics.
            return False, detail[-1][:180] if detail else "Encoder smoke test failed"
    except (OSError, subprocess.TimeoutExpired) as error:
        return False, type(error).__name__


@lru_cache(maxsize=1)
def encoder_capabilities() -> dict[str, object]:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return {
            "available": False,
            "version": None,
            "encoders": {
                "h264_qsv": {"listed": False, "smokeTest": False},
                "libx264": {"listed": False, "smokeTest": False},
            },
            "selected": None,
            "fallbackReason": "FFmpeg is not available on PATH",
        }
    try:
        version_result = subprocess.run(
            [ffmpeg, "-hide_banner", "-version"],
            capture_output=True,
            text=True,
            timeout=8,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        encoders_result = subprocess.run(
            [ffmpeg, "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            timeout=8,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return {
            "available": False,
            "version": None,
            "encoders": {
                "h264_qsv": {"listed": False, "smokeTest": False},
                "libx264": {"listed": False, "smokeTest": False},
            },
            "selected": None,
            "fallbackReason": type(error).__name__,
        }
    catalog = encoders_result.stdout + encoders_result.stderr
    encoder_values: dict[str, dict[str, object]] = {}
    smoke_errors: dict[str, str] = {}
    for encoder in ("h264_qsv", "libx264"):
        listed = any(
            len(fields := line.split()) >= 2 and fields[1] == encoder
            for line in catalog.splitlines()
        )
        smoke = False
        if listed:
            smoke, reason = _smoke_encoder(ffmpeg, encoder)
            if reason:
                smoke_errors[encoder] = reason
        encoder_values[encoder] = {"listed": listed, "smokeTest": smoke}
    if encoder_values["h264_qsv"]["smokeTest"]:
        selected = "h264_qsv"
        fallback_reason = None
    elif encoder_values["libx264"]["smokeTest"]:
        selected = "libx264"
        fallback_reason = (
            "h264_qsv is not listed by FFmpeg"
            if not encoder_values["h264_qsv"]["listed"]
            else smoke_errors.get("h264_qsv", "h264_qsv smoke test failed")
        )
    else:
        selected = None
        fallback_reason = "Neither h264_qsv nor libx264 passed its smoke test"
    version = version_result.stdout.splitlines()[0] if version_result.stdout else None
    return {
        "available": version_result.returncode == 0 and encoders_result.returncode == 0,
        "version": version[:180] if version else None,
        "encoders": encoder_values,
        "selected": selected,
        "fallbackReason": fallback_reason,
    }


def choose_encoder() -> EncoderChoice:
    capabilities = encoder_capabilities()
    selected = capabilities.get("selected")
    if selected not in ("h264_qsv", "libx264"):
        raise RuntimeError("No working H.264 encoder is available")
    return EncoderChoice(
        name=str(selected),
        fallback_reason=(
            str(capabilities["fallbackReason"])
            if capabilities.get("fallbackReason") is not None
            else None
        ),
    )


def ffmpeg_diagnostics() -> dict[str, object]:
    capabilities = encoder_capabilities()
    ffprobe = shutil.which("ffprobe")
    probe_available = False
    if ffprobe:
        try:
            response = subprocess.run(
                [ffprobe, "-hide_banner", "-version"],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            probe_available = response.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            pass
    return {
        **capabilities,
        "ffprobeAvailable": probe_available,
    }


def storage_diagnostics(root: Path) -> dict[str, int | bool]:
    try:
        usage = shutil.disk_usage(root)
        return {
            "available": True,
            "totalBytes": usage.total,
            "freeBytes": usage.free,
        }
    except OSError:
        return {"available": False, "totalBytes": 0, "freeBytes": 0}


def cleanup_stale_worker_files(
    root: Path,
    *,
    older_than_seconds: int = 24 * 60 * 60,
    active_job: UUID | None = None,
    now: float | None = None,
) -> int:
    """Remove only old UUID-named render workdirs and their partial export files."""
    cutoff = (time.time() if now is None else now) - older_than_seconds
    removed = 0
    temporary = root / "temp"
    exports = root / "exports"
    if temporary.is_dir():
        for path in temporary.iterdir():
            try:
                job_id = UUID(path.name)
            except ValueError:
                continue
            if job_id == active_job or path.is_symlink():
                continue
            try:
                if path.stat().st_mtime < cutoff and path.is_dir():
                    shutil.rmtree(path)
                    removed += 1
            except OSError:
                continue
    if exports.is_dir():
        for path in exports.glob(".*.part.mp4"):
            job_text = path.name[1 : -len(".part.mp4")]
            try:
                UUID(job_text)
                if path.stat().st_mtime < cutoff:
                    path.unlink()
                    removed += 1
            except (ValueError, OSError):
                continue
    return removed


def expected_free_bytes(width: int, height: int, frames: int, fps: int) -> int:
    seconds = frames / fps
    estimated_output = int(seconds * 2 * 1024 * 1024)
    return 64 * 1024 * 1024 + estimated_output


def resource_sampler(pid: int):
    """Return a sampler closure for the child encoder's current working set."""
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        class MemoryCounters(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        psapi = ctypes.WinDLL("psapi", use_last_error=True)
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        psapi.GetProcessMemoryInfo.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(MemoryCounters),
            wintypes.DWORD,
        ]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return lambda: 0

        def sample() -> int:
            counters = MemoryCounters()
            counters.cb = ctypes.sizeof(counters)
            if psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                return int(counters.WorkingSetSize)
            return 0

        sample.close = lambda: kernel.CloseHandle(handle)  # type: ignore[attr-defined]
        return sample
    proc_status = Path(f"/proc/{pid}/status")

    def sample() -> int:
        try:
            for line in proc_status.read_text(encoding="ascii").splitlines():
                if line.startswith("VmRSS:"):
                    return int(line.split()[1]) * 1024
        except (OSError, ValueError, IndexError):
            pass
        return 0

    sample.close = lambda: None  # type: ignore[attr-defined]
    return sample


class EncoderChoice:
    def __init__(self, name: str, fallback_reason: str | None):
        self.name = name
        self.fallback_reason = fallback_reason
