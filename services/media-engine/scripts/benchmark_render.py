"""Measure genuine synthetic preview/final renders on the current local machine."""

from __future__ import annotations

import argparse
import json
import os
import platform
import threading
import time
from pathlib import Path
from uuid import uuid4

from reelforge_worker.models import RenderRequest, validate_manifest
from reelforge_worker.renderer import render
from reelforge_worker.reliability import encoder_capabilities, storage_diagnostics


def run_benchmarks(duration_seconds: int) -> dict[str, object]:
    configured_root = os.environ.get("STORAGE_ROOT")
    if not configured_root or not Path(configured_root).is_absolute():
        raise RuntimeError("Set STORAGE_ROOT to an existing absolute directory before benchmarking")
    root = Path(configured_root).resolve(strict=True)
    for directory in ("fonts", "assets", "temp", "exports"):
        (root / directory).mkdir(parents=True, exist_ok=True)

    manifest = validate_manifest(
        {
            "schemaVersion": 1,
            "projectId": str(uuid4()),
            "composition": {
                "width": 360,
                "height": 640,
                "fps": 30,
                "durationFrames": duration_seconds * 30,
            },
            "tracks": [],
            "export": {
                "format": "mp4",
                "videoCodec": "libx264",
                "pixelFormat": "yuv420p",
                "faststart": True,
            },
        }
    )
    results: list[dict[str, object]] = []
    for profile, dimensions in (
        ("preview", (360, 640)),
        ("final", (1080, 1920)),
    ):
        job_id = uuid4()
        disk_before = storage_diagnostics(root)
        started = time.perf_counter()
        result = render(
            job_id,
            RenderRequest(manifest=manifest, profile=profile),
            lambda _state, _progress: None,
            threading.Event(),
        )
        wall_seconds = round(time.perf_counter() - started, 3)
        output = root / str(result["relativePath"])
        try:
            metrics = result["metrics"]
            results.append(
                {
                    "profile": profile,
                    "width": dimensions[0],
                    "height": dimensions[1],
                    "fps": manifest.composition.fps,
                    "frames": manifest.composition.durationFrames,
                    "durationSeconds": duration_seconds,
                    "renderWallSeconds": wall_seconds,
                    "encodeAndValidationSeconds": metrics["renderWallSeconds"],
                    "encoder": metrics["encoder"],
                    "outputBytes": output.stat().st_size,
                    "encoderPeakWorkingSetBytes": metrics["encoderPeakWorkingSetBytes"],
                    "diskFreeBeforeBytes": disk_before["freeBytes"],
                    "diskFreeAfterBytes": storage_diagnostics(root)["freeBytes"],
                }
            )
        finally:
            output.unlink(missing_ok=True)
    return {
        "benchmark": "synthetic-testsrc2",
        "platform": platform.platform(),
        "python": platform.python_version(),
        "logicalCpuCount": os.cpu_count(),
        "reportedProcessor": platform.processor() or None,
        "ffmpeg": encoder_capabilities(),
        "results": results,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--duration-seconds", type=int, default=5)
    arguments = parser.parse_args()
    if not 5 <= arguments.duration_seconds <= 60:
        parser.error("duration must be between 5 and 60 seconds")
    try:
        result = run_benchmarks(arguments.duration_seconds)
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"benchmark failed: {error}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
