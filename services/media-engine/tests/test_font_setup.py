from __future__ import annotations

from pathlib import Path

import pytest

from reelforge_worker.font_setup import build_font_bundle


def test_font_bundle_uses_configured_storage_root(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("STORAGE_ROOT", str(tmp_path))

    destination = build_font_bundle()

    assert destination == tmp_path / "fonts" / "NotoSans-ReelForge.ttf"
    assert destination.is_file()
    for package in ("noto-sans", "noto-sans-devanagari", "noto-sans-oriya"):
        assert (tmp_path / "fonts" / "licenses" / f"{package}-OFL.txt").is_file()


def test_font_setup_rejects_relative_storage_root(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("STORAGE_ROOT", "relative-storage")

    with pytest.raises(RuntimeError, match="STORAGE_ROOT must be an absolute path"):
        build_font_bundle()
