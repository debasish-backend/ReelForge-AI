"""Controlled storage and asset verification for render inputs."""

from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path, PureWindowsPath
from uuid import UUID

from .models import ResolvedAsset

MAX_ASSET_BYTES = 512 * 1024 * 1024


class AssetError(ValueError):
    """An asset is missing, unsafe, corrupt, or not valid media."""


def storage_root() -> Path:
    configured = os.environ.get("STORAGE_ROOT")
    if not configured:
        raise AssetError("STORAGE_ROOT is not configured")
    if not Path(configured).is_absolute():
        raise AssetError("STORAGE_ROOT must be an absolute path")
    root = Path(configured).resolve(strict=True)
    if not root.is_dir():
        raise AssetError("STORAGE_ROOT must be a directory")
    return root


def resolve_storage_path(storage_root_value: str | Path, relative_path: str) -> Path:
    if not relative_path or "\x00" in relative_path:
        raise ValueError("Asset path is empty or invalid")
    windows_path = PureWindowsPath(relative_path)
    candidate_path = Path(relative_path)
    if candidate_path.is_absolute() or windows_path.is_absolute() or windows_path.drive:
        raise ValueError("Asset path must be relative to storage")
    parts = relative_path.replace("\\", "/").split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ValueError(
            "Path escapes or contains an unsafe segment in the configured storage root"
        )
    root = Path(storage_root_value).resolve(strict=False)
    target = (root / Path(*parts)).resolve(strict=False)
    if target != root and root not in target.parents:
        raise ValueError("Path escapes the configured storage root")
    return target


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_asset(asset_id: UUID, reference: ResolvedAsset, kind: str) -> Path:
    root = storage_root()
    allowed_prefix = "fonts" if kind == "font" else "assets"
    path = resolve_storage_path(root, reference.relativePath)
    if Path(reference.relativePath).parts[0].casefold() != allowed_prefix:
        raise AssetError(f"Asset {asset_id} must be stored under storage/{allowed_prefix}")
    if not path.is_file():
        raise AssetError(f"Asset {asset_id} is missing from storage/{allowed_prefix}")
    if path.stat().st_size > MAX_ASSET_BYTES:
        raise AssetError(f"Asset {asset_id} exceeds the 512 MiB size limit")
    if _sha256(path) != reference.sha256:
        raise AssetError(f"Asset {asset_id} checksum does not match the resolved snapshot")
    if kind != "font":
        probe = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type",
                "-of",
                "csv=p=0",
                str(path),
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=15,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if probe.returncode != 0 or not probe.stdout.strip():
            raise AssetError(f"Asset {asset_id} is not readable media")
        stream_types = set(probe.stdout.splitlines())
        expected = {"audio"} if kind == "audio" else {"video", "image"}
        if not stream_types.intersection(expected):
            raise AssetError(f"Asset {asset_id} does not contain a {kind} stream")
    return path
