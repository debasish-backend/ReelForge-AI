"""Build the local, openly licensed ReelForge text font from pinned Fontsource subsets."""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path

from fontTools.merge import Merger
from fontTools.ttLib import TTFont


def repository_root() -> Path:
    return Path(__file__).resolve().parents[3]


def build_font_bundle(storage_root: Path | None = None) -> Path:
    repo = repository_root()
    node_modules = repo / "node_modules" / "@fontsource"
    sources = [
        node_modules / "noto-sans" / "files" / "noto-sans-latin-400-normal.woff",
        node_modules
        / "noto-sans-devanagari"
        / "files"
        / "noto-sans-devanagari-devanagari-400-normal.woff",
        node_modules / "noto-sans-oriya" / "files" / "noto-sans-oriya-oriya-400-normal.woff",
    ]
    if not all(path.is_file() for path in sources):
        raise RuntimeError("Pinned Noto Sans OFL font subsets are missing; rerun pnpm install")
    configured_root = storage_root or Path(os.environ.get("STORAGE_ROOT", str(repo / "storage")))
    if not configured_root.is_absolute():
        raise RuntimeError("STORAGE_ROOT must be an absolute path")
    destination = configured_root.resolve() / "fonts" / "NotoSans-ReelForge.ttf"
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, suffix=".ttf", delete=False) as temp:
        temp_path = Path(temp.name)
    try:
        Merger().merge([str(path) for path in sources]).save(str(temp_path))
        font = TTFont(temp_path)
        cmap = set().union(*(set(table.cmap) for table in font["cmap"].tables))
        required = [ord(char) for char in "English नमस्ते ଓଡ଼ିଆ"]
        missing = [
            chr(codepoint)
            for codepoint in required
            if codepoint not in cmap and not chr(codepoint).isspace()
        ]
        if missing:
            raise RuntimeError(f"Font bundle lacks required glyphs: {''.join(missing)}")
        font.close()
        os.replace(temp_path, destination)
    finally:
        temp_path.unlink(missing_ok=True)
    license_dir = destination.parent / "licenses"
    license_dir.mkdir(exist_ok=True)
    for package in ("noto-sans", "noto-sans-devanagari", "noto-sans-oriya"):
        shutil.copy2(node_modules / package / "LICENSE", license_dir / f"{package}-OFL.txt")
    print(f"Font bundle ready: {destination}")
    return destination


if __name__ == "__main__":
    build_font_bundle()
