"""Bounded, local FFmpeg render pipeline for render manifest v1."""

from __future__ import annotations

import json
import errno
import os
import queue
import re
import regex
import shutil
import subprocess
import threading
import time
from collections import deque
from functools import lru_cache
from pathlib import Path
from typing import Callable
from uuid import UUID

from PIL import ImageFont
from fontTools.ttLib import TTFont

from .models import AudioTrack, RenderManifest, RenderRequest, TextTrack, VisualTrack
from .paths import AssetError, storage_root, verify_asset
from .reliability import (
    choose_encoder,
    encoder_output_options,
    expected_free_bytes,
    log_event,
    resource_sampler,
)

Progress = Callable[[str, float], None]
MAX_RENDER_SECONDS = 900
MAX_FRAME_COUNT = 1800


class RenderError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _which(name: str) -> str:
    path = shutil.which(name)
    if not path:
        raise RenderError("TOOL_MISSING", f"Required executable {name} is not on PATH")
    return path


@lru_cache(maxsize=1)
def text_shaping_ready() -> bool:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return False
    try:
        help_text = subprocess.run(
            [ffmpeg, "-hide_banner", "-h", "filter=drawtext"],
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        build = subprocess.run(
            [ffmpeg, "-buildconf"],
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return "text_shaping" in (help_text.stdout + help_text.stderr) and "--enable-libharfbuzz" in (
        build.stdout + build.stderr
    )


def _target_dimensions(request: RenderRequest) -> tuple[int, int, int, int]:
    composition = request.manifest.composition
    width, height = (360, 640) if request.profile == "preview" else (1080, 1920)
    if composition.durationFrames > MAX_FRAME_COUNT:
        raise RenderError("LIMIT_EXCEEDED", "Render duration exceeds the 60-second limit")
    return width, height, composition.fps, composition.durationFrames


def _check_manifest(manifest: RenderManifest) -> None:
    duration = manifest.composition.durationFrames
    seen: set[UUID] = set()
    for track in manifest.tracks:
        if track.id in seen:
            raise RenderError("INVALID_MANIFEST", "Track IDs must be unique")
        seen.add(track.id)
        if track.startFrame + track.durationFrames > duration:
            raise RenderError(
                "INVALID_MANIFEST", f"Track {track.id} extends beyond the composition"
            )
        if (
            isinstance(track, AudioTrack)
            and track.fadeInFrames + track.fadeOutFrames > track.durationFrames
        ):
            raise RenderError(
                "INVALID_MANIFEST", f"Audio fades exceed the duration of track {track.id}"
            )
        if isinstance(track, VisualTrack) and track.transform.rotation != 0:
            raise RenderError(
                "UNSUPPORTED_EFFECT", "Visual rotation is not supported by this renderer version"
            )


def _wrap_text(content: str, font_path: Path, size: int, max_width: int) -> list[str]:
    font = ImageFont.truetype(str(font_path), size)
    result: list[str] = []
    for paragraph in content.splitlines() or [content]:
        words = paragraph.split()
        if not words:
            result.append("")
            continue
        line = ""
        for word in words:
            candidate = f"{line} {word}".strip()
            if font.getlength(candidate) <= max_width:
                line = candidate
            else:
                if line:
                    result.append(line)
                # Split overlong unbroken runs by code point, keeping the output bounded.
                line = ""
                for cluster in regex.findall(r"\X", word):
                    candidate = line + cluster
                    if line and font.getlength(candidate) > max_width:
                        result.append(line)
                        line = cluster
                    else:
                        line = candidate
        if line:
            result.append(line)
    if len(result) > 12:
        raise RenderError("TEXT_TOO_TALL", "Text wraps to more than 12 lines")
    return result


def _check_font_glyphs(font_path: Path, content: str) -> None:
    try:
        font = TTFont(font_path)
        coverage = set().union(*(set(table.cmap) for table in font["cmap"].tables))
        font.close()
    except Exception as error:
        raise RenderError("FONT_INVALID", "Selected text font could not be read") from error
    missing = sorted(
        {
            character
            for character in content
            if not character.isspace() and ord(character) not in coverage
        }
    )
    if missing:
        codepoints = ", ".join(f"U+{ord(character):04X}" for character in missing[:8])
        raise RenderError(
            "FONT_GLYPH_MISSING",
            f"Selected font does not contain required text glyphs ({codepoints})",
        )


def _run_checked(
    args: list[str], *, cwd: Path, timeout: int = 60
) -> subprocess.CompletedProcess[str]:
    try:
        result = subprocess.run(
            args,
            cwd=cwd,
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as error:
        raise RenderError(
            "PROCESS_TIMEOUT", "FFmpeg preparation exceeded its time limit"
        ) from error
    if result.returncode:
        # FFmpeg can include filesystem details in stderr; return only the stable diagnostic tail.
        detail = result.stderr.strip().splitlines()
        raise RenderError(
            "FFMPEG_FAILED", detail[-1][:300] if detail else "FFmpeg preparation failed"
        )
    return result


def _make_text_layer(
    track: TextTrack,
    index: int,
    font_path: Path,
    width: int,
    height: int,
    fps: int,
    workdir: Path,
) -> tuple[Path, float, int, int]:
    font_size = max(8, round(track.fontSize * height / 640))
    margin = round(width * 0.08)
    max_width = min(round(width * track.maxWidth), width - 2 * margin)
    lines = _wrap_text(track.content, font_path, font_size, max_width)
    line_count = len(lines)
    layer_height = min(
        round(height * 0.5), max(font_size * 2, round(font_size * 1.65 * line_count))
    )
    layer_path = workdir / f"text-{index:02d}.png"
    align_factor = {"left": 0.0, "center": 0.5, "right": 1.0}[track.alignment]
    x = {"left": "0", "center": "(w-text_w)/2", "right": "w-text_w"}[track.alignment]
    align = {"left": "left", "center": "center", "right": "right"}[track.alignment]
    color = track.color[1:]
    # Relative ASCII paths are used inside the filter graph to avoid Windows drive-colon escaping.
    line_filters = []
    for line_index, line in enumerate(lines):
        text_path = workdir / f"text-{index:02d}-{line_index:02d}.txt"
        text_path.write_text(line, encoding="utf-8", newline="")
        line_filters.append(
            f"drawtext=fontfile={font_path.name}:textfile={text_path.name}:expansion=none:text_shaping=1:"
            f"fontcolor=0x{color}:fontsize={font_size}:text_align={align}:"
            f"x='{x}':y={round(line_index * font_size * 1.65)}:fix_bounds=1"
        )
    filter_value = ",".join(line_filters)
    _run_checked(
        [
            _which("ffmpeg"),
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"color=c=black@0.0:s={max_width}x{layer_height}:r={fps},format=rgba",
            "-vf",
            filter_value,
            "-frames:v",
            "1",
            "-y",
            layer_path.name,
        ],
        cwd=workdir,
    )
    anchor_x = round(track.position.x * width)
    anchor_x = max(
        margin + round(max_width * align_factor),
        min(width - margin - round(max_width * (1 - align_factor)), anchor_x),
    )
    anchor_y = round(track.position.y * height)
    anchor_y = max(round(height * 0.12), min(round(height * 0.88) - layer_height, anchor_y))
    return layer_path, align_factor, anchor_x, anchor_y


def _read_probe(path: Path) -> dict[str, object]:
    process = subprocess.run(
        [
            _which("ffprobe"),
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            str(path),
        ],
        check=False,
        capture_output=True,
        text=True,
        timeout=20,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if process.returncode:
        raise RenderError("PROBE_FAILED", "ffprobe could not read the completed MP4")
    return json.loads(process.stdout)


def validate_output(
    path: Path, width: int, height: int, fps: int, frames: int, audio_expected: bool
) -> dict[str, object]:
    probe = _read_probe(path)
    streams = probe.get("streams", [])
    video = next((stream for stream in streams if stream.get("codec_type") == "video"), None)
    audio = next((stream for stream in streams if stream.get("codec_type") == "audio"), None)
    expected_duration = frames / fps
    try:
        actual_duration = float(probe["format"]["duration"])
        actual_fps = float(video["avg_frame_rate"].split("/")[0]) / float(
            video["avg_frame_rate"].split("/")[1]
        )
        actual_frames = int(video["nb_frames"])
    except (KeyError, TypeError, ValueError, ZeroDivisionError, AttributeError) as error:
        raise RenderError(
            "OUTPUT_INVALID", "ffprobe output is missing required MP4 metadata"
        ) from error
    if not video or video.get("codec_name") != "h264" or video.get("pix_fmt") != "yuv420p":
        raise RenderError("OUTPUT_INVALID", "Output video must use H.264 with yuv420p")
    if (video.get("width"), video.get("height")) != (width, height):
        raise RenderError("OUTPUT_INVALID", "Output dimensions do not match the requested profile")
    if (
        actual_frames != frames
        or abs(actual_fps - fps) > 0.01
        or abs(actual_duration - expected_duration) > (1 / fps)
    ):
        raise RenderError(
            "OUTPUT_INVALID", "Output frame rate or duration does not match the composition"
        )
    if audio_expected and (not audio or audio.get("codec_name") != "aac"):
        raise RenderError(
            "OUTPUT_INVALID", "Audio was requested but an AAC stream was not produced"
        )
    if not audio_expected and audio:
        raise RenderError("OUTPUT_INVALID", "Silent output unexpectedly contains an audio stream")
    peak_dbfs: float | None = None
    audio_duration: float | None = None
    if audio_expected and audio:
        try:
            audio_duration = float(audio.get("duration", probe["format"]["duration"]))
        except (TypeError, ValueError, KeyError):
            raise RenderError("OUTPUT_INVALID", "Audio duration could not be verified")
        if abs(audio_duration - expected_duration) > (1 / fps):
            raise RenderError("OUTPUT_INVALID", "Audio duration does not match the composition")
        measured = subprocess.run(
            [
                _which("ffmpeg"),
                "-hide_banner",
                "-i",
                str(path),
                "-map",
                "0:a:0",
                "-af",
                "volumedetect",
                "-f",
                "null",
                os.devnull,
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        peak = re.search(r"max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB", measured.stderr)
        if measured.returncode != 0 or not peak:
            raise RenderError("OUTPUT_INVALID", "Audio peak could not be measured")
        peak_dbfs = float(peak.group(1)) if peak.group(1) != "-inf" else float("-inf")
        if peak_dbfs > 0:
            raise RenderError("AUDIO_CLIPPING", "Rendered audio exceeds 0 dBFS")
    return {
        "codec": video["codec_name"],
        "pixelFormat": video["pix_fmt"],
        "width": width,
        "height": height,
        "fps": fps,
        "frames": actual_frames,
        "durationSeconds": actual_duration,
        "audioCodec": audio.get("codec_name") if audio else None,
        "audioDurationSeconds": audio_duration,
        "audioPeakDbfs": peak_dbfs,
    }


def _progress_reader(stream, messages: queue.Queue[str | None]) -> None:
    try:
        for line in stream:
            messages.put(line.rstrip())
    finally:
        messages.put(None)


def render(
    job_id: UUID,
    request: RenderRequest,
    progress: Progress,
    cancelled: threading.Event,
    *,
    excluded_encoders: tuple[str, ...] = (),
    _render_started: float | None = None,
) -> dict[str, object]:
    _check_manifest(request.manifest)
    width, height, fps, frames = _target_dimensions(request)
    root = storage_root()
    try:
        free_bytes = shutil.disk_usage(root).free
    except OSError as error:
        raise RenderError("STORAGE_UNAVAILABLE", "Local render storage is unavailable") from error
    required_bytes = expected_free_bytes(width, height, frames, fps)
    if free_bytes < required_bytes:
        raise RenderError(
            "DISK_SPACE_LOW",
            f"Rendering needs at least {required_bytes // (1024 * 1024)} MiB free; "
            f"only {free_bytes // (1024 * 1024)} MiB is available",
        )
    try:
        encoder = choose_encoder(excluded_encoders)
    except RuntimeError as error:
        raise RenderError("CODEC_MISSING", str(error)) from error
    workdir = root / "temp" / str(job_id)
    output_dir = root / "exports"
    workdir.mkdir(parents=True, exist_ok=False)
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"{job_id}.mp4"
    partial_output = output_dir / f".{job_id}.part.mp4"
    ffmpeg = _which("ffmpeg")
    render_started = _render_started or time.monotonic()
    last_progress = [0.0]

    def report_progress(state: str, value: float) -> None:
        last_progress[0] = max(last_progress[0], value)
        progress(state, last_progress[0])

    if encoder.fallback_reason:
        log_event(
            30,
            "encoder.fallback",
            encoder=encoder.name,
            reason=encoder.fallback_reason,
        )
    log_event(
        20,
        "render.started",
        job_id=str(job_id),
        profile=request.profile,
        width=width,
        height=height,
        fps=fps,
        frames=frames,
        encoder=encoder.name,
    )
    encode_started = False
    try:
        font_bundle = root / "fonts" / "NotoSans-ReelForge.ttf"
        background = request.manifest.composition.backgroundColor
        source = (
            f"color=c=0x{background[1:]}:s={width}x{height}:r={fps}"
            if background
            else f"testsrc2=size={width}x{height}:rate={fps}"
        )
        input_args = ["-f", "lavfi", "-i", source]
        filters: list[str] = []
        previous = "0:v"
        sorted_tracks = sorted(request.manifest.tracks, key=lambda item: item.zIndex)
        asset_paths: dict[UUID, Path] = {}
        for track in sorted_tracks:
            if isinstance(track, (AudioTrack, VisualTrack)):
                asset_id = track.assetId
                reference = request.resolvedAssets.get(asset_id)
                if reference is None:
                    raise AssetError(
                        f"Asset {asset_id} is missing from the resolved render snapshot"
                    )
                kind = "audio" if isinstance(track, AudioTrack) else "visual"
                if asset_id not in asset_paths:
                    asset_paths[asset_id] = verify_asset(asset_id, reference, kind)
        video_tracks = [item for item in sorted_tracks if isinstance(item, VisualTrack)]
        text_tracks = [item for item in sorted_tracks if isinstance(item, TextTrack)]
        audio_tracks = [item for item in sorted_tracks if isinstance(item, AudioTrack)]
        if text_tracks and not text_shaping_ready():
            raise RenderError(
                "TEXT_SHAPING_UNAVAILABLE",
                "FFmpeg must include drawtext with libharfbuzz for correctly shaped Hindi and Odia text",
            )
        if (
            text_tracks
            and not font_bundle.is_file()
            and any(item.fontAssetId is None for item in text_tracks)
        ):
            raise RenderError(
                "FONT_MISSING",
                "Run scripts/setup.ps1 to install the licensed Hindi/Odia font bundle",
            )
        input_index = 1
        for track_index, track in enumerate(video_tracks):
            path = asset_paths[track.assetId]
            if track.type == "image":
                input_args.extend(["-loop", "1", "-framerate", str(fps), "-i", str(path)])
            else:
                input_args.extend(
                    [
                        "-stream_loop",
                        "-1",
                        "-ss",
                        f"{track.sourceStartFrame / fps:.6f}",
                        "-i",
                        str(path),
                    ]
                )
            scale_mode = "increase" if track.fit == "cover" else "decrease"
            clip = f"v{track_index}"
            cinematic = {effect.type: effect.amount for effect in track.effects}
            zoom = cinematic.get("pan-zoom", 0)
            fade = cinematic.get("fade", 0)
            vignette = cinematic.get("vignette", 0)
            filters.append(
                f"[{input_index}:v]setpts=PTS-STARTPTS,scale={width}:{height}:force_original_aspect_ratio={scale_mode},"
                f"{'crop' if track.fit == 'cover' else 'pad'}={width}:{height}"
                f"{'' if track.fit == 'cover' else ':(ow-iw)/2:(oh-ih)/2'},"
                f"scale=w='iw*{track.transform.scale}*(1+{zoom * 0.18:.4f}*n/{track.durationFrames})':"
                f"h='ih*{track.transform.scale}*(1+{zoom * 0.18:.4f}*n/{track.durationFrames})':eval=frame,"
                f"eq=brightness={sum(e.amount for e in track.effects if e.type == 'brightness'):.4f}:"
                f"contrast={1 + sum(e.amount for e in track.effects if e.type == 'contrast'):.4f}:"
                f"saturation={1 + sum(e.amount for e in track.effects if e.type == 'saturation'):.4f}"
                f"{f',vignette=angle={vignette * 0.6:.4f}' if vignette else ''}"
                f"{f',format=rgba,fade=t=in:st=0:d={fade * 0.5:.4f}:alpha=1' if fade else ''}[{clip}]"
            )
            x = f"(W-w)/2+{track.transform.x:.4f}*W+{zoom * 0.06:.4f}*W*t/{track.durationFrames / fps:.6f}"
            y = f"(H-h)/2+{track.transform.y:.4f}*H"
            next_label = f"mix{track_index}"
            start = track.startFrame / fps
            end = (track.startFrame + track.durationFrames) / fps
            filters.append(
                f"[{previous}][{clip}]overlay=x='{x}':y='{y}':eof_action=pass:"
                f"enable='between(t,{start:.6f},{end:.6f})'[{next_label}]"
            )
            previous = next_label
            input_index += 1
        text_layer_args: list[str] = []
        for i, track in enumerate(text_tracks):
            selected_font = font_bundle
            if track.fontAssetId is not None:
                reference = request.resolvedAssets.get(track.fontAssetId)
                if reference is None:
                    raise AssetError(
                        f"Font asset {track.fontAssetId} is missing from the resolved render snapshot"
                    )
                selected_font = verify_asset(track.fontAssetId, reference, "font")
                if selected_font.suffix.casefold() not in (".ttf", ".otf"):
                    raise RenderError("FONT_INVALID", "Selected font must be a TTF or OTF file")
            _check_font_glyphs(selected_font, track.content)
            local_font = workdir / f"font-{i:02d}{selected_font.suffix.casefold()}"
            shutil.copy2(selected_font, local_font)
            if track.animation == "word-reveal":
                units = regex.findall(r"\S+\s*", track.content)
            elif track.animation == "line-reveal":
                units = [
                    line + "\n"
                    for line in _wrap_text(
                        track.content,
                        local_font,
                        max(8, round(track.fontSize * height / 640)),
                        min(round(width * track.maxWidth), width - 2 * round(width * 0.08)),
                    )
                ]
            else:
                units = [track.content]
            if not units or len(units) > 24:
                raise RenderError(
                    "TEXT_REVEAL_LIMIT", "Text reveal supports 1 to 24 words or lines"
                )
            for unit_index in range(len(units)):
                variant = track.model_copy(
                    update={"content": "".join(units[: unit_index + 1]).rstrip()}
                )
                layer, align_factor, anchor_x, anchor_y = _make_text_layer(
                    variant, i * 24 + unit_index, local_font, width, height, fps, workdir
                )
                text_layer_args.extend(["-loop", "1", "-framerate", str(fps), "-i", str(layer)])
                label = f"text{i}_{unit_index}"
                start_frame = track.startFrame + round(
                    unit_index * min(track.durationFrames, fps * 2) / len(units)
                )
                end_frame = (
                    (
                        track.startFrame
                        + round((unit_index + 1) * min(track.durationFrames, fps * 2) / len(units))
                    )
                    if unit_index < len(units) - 1
                    else track.startFrame + track.durationFrames
                )
                start = start_frame / fps
                end = end_frame / fps
                filters.append(f"[{input_index}:v]format=rgba,setpts=PTS-STARTPTS[{label}]")
                if track.animation == "fade-in":
                    filters.append(f"[{label}]fade=t=in:st=0:d=0.25:alpha=1[{label}f]")
                    label += "f"
                elif track.animation == "pop":
                    filters.append(
                        f"[{label}]scale=w='iw*(0.8+0.2*min(t/0.18\\,1))':"
                        f"h='ih*(0.8+0.2*min(t/0.18\\,1))':eval=frame[{label}p]"
                    )
                    label += "p"
                next_label = f"textmix{i}_{unit_index}"
                anchor = f"{anchor_x}-overlay_w*{align_factor:.4f}"
                filters.append(
                    f"[{previous}][{label}]overlay=x='{anchor}':y={anchor_y}:eof_action=pass:"
                    f"enable='between(t,{start:.6f},{end:.6f})'[{next_label}]"
                )
                previous = next_label
                input_index += 1
        input_args.extend(text_layer_args)
        if audio_tracks:
            audio_labels: list[str] = []
            narration_labels: list[str] = []
            ducked_music_labels: list[str] = []
            for audio_index, track in enumerate(audio_tracks):
                audio_path = asset_paths[track.assetId]
                if track.loop:
                    input_args.extend(["-stream_loop", "-1"])
                input_args.extend(
                    ["-ss", f"{track.sourceStartFrame / fps:.6f}", "-i", str(audio_path)]
                )
                audio_input = input_index
                input_index += 1
                start = track.startFrame / fps
                duration = track.durationFrames / fps
                chain = (
                    f"[{audio_input}:a]atrim=duration={duration:.6f},asetpts=PTS-STARTPTS,"
                    f"volume={track.gain:.4f}"
                )
                if track.fadeInFrames:
                    chain += f",afade=t=in:st=0:d={track.fadeInFrames / fps:.6f}"
                if track.fadeOutFrames:
                    fade_start = max(0, duration - track.fadeOutFrames / fps)
                    chain += f",afade=t=out:st={fade_start:.6f}:d={track.fadeOutFrames / fps:.6f}"
                label = f"audio{audio_index}"
                chain += (
                    f",adelay={round(start * 1000)}:all=1,apad=whole_dur={frames / fps:.6f},"
                    f"atrim=duration={frames / fps:.6f}[{label}]"
                )
                filters.append(chain)
                audio_labels.append(label)
                if track.role == "narration":
                    narration_labels.append(label)
                if track.role == "music" and track.ducking:
                    ducked_music_labels.append(label)
            if narration_labels and ducked_music_labels:
                sidechain = "narration_sidechain"
                split_side_labels: list[str] = []
                for index, label in enumerate(narration_labels):
                    mix_label = f"narration_mix{index}"
                    side_label = f"narration_side{index}"
                    filters.append(f"[{label}]asplit=2[{mix_label}][{side_label}]")
                    audio_labels[audio_labels.index(label)] = mix_label
                    split_side_labels.append(side_label)
                if len(split_side_labels) == 1:
                    filters.append(f"[{split_side_labels[0]}]anull[{sidechain}]")
                else:
                    inputs = "".join(f"[{label}]" for label in split_side_labels)
                    filters.append(
                        f"{inputs}amix=inputs={len(split_side_labels)}:duration=longest:"
                        f"normalize=0:dropout_transition=0[{sidechain}]"
                    )
                duck_side_labels = [sidechain]
                if len(ducked_music_labels) > 1:
                    duck_side_labels = [
                        f"duck_side{index}" for index in range(len(ducked_music_labels))
                    ]
                    outputs = "".join(f"[{label}]" for label in duck_side_labels)
                    filters.append(f"[{sidechain}]asplit={len(ducked_music_labels)}{outputs}")
                for index, label in enumerate(ducked_music_labels):
                    ducked = f"ducked_music{index}"
                    filters.append(
                        f"[{label}][{duck_side_labels[index]}]sidechaincompress=threshold=0.035:ratio=8:"
                        f"attack=20:release=300[{ducked}]"
                    )
                    audio_labels[audio_labels.index(label)] = ducked
            if len(audio_labels) == 1:
                mix_input = f"[{audio_labels[0]}]"
            else:
                mix_input = "".join(f"[{label}]" for label in audio_labels)
                filters.append(
                    f"{mix_input}amix=inputs={len(audio_labels)}:duration=longest:"
                    "normalize=0:dropout_transition=0[audiomix]"
                )
                mix_input = "[audiomix]"
            filters.append(f"{mix_input}alimiter=limit=0.89:level=disabled[aout]")
            output_audio = ["-map", "[aout]", "-c:a", "aac", "-b:a", "128k"]
        else:
            output_audio = ["-an"]
        filter_graph = ";".join(filters) if filters else ""
        args = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-filter_threads",
            "2",
            "-filter_complex_threads",
            "2",
            *input_args,
        ]
        if filter_graph:
            args.extend(["-filter_complex", filter_graph])
            args.extend(["-map", f"[{previous}]"])
        else:
            args.extend(["-map", "0:v"])
        encoder_args = encoder_output_options(encoder.name, request.profile)
        args.extend(
            [
                *output_audio,
                "-frames:v",
                str(frames),
                "-r",
                str(fps),
                "-c:v",
                encoder.name,
                *encoder_args,
                "-pix_fmt",
                "yuv420p",
                "-threads:v",
                "2",
                "-movflags",
                "+faststart",
                "-progress",
                "pipe:1",
                "-y",
                str(partial_output),
            ]
        )
        if cancelled.is_set():
            raise RenderError("CANCELLED", "Render was cancelled")
        report_progress("RENDERING", 0.05)
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        encode_started = True
        process = subprocess.Popen(
            args,
            cwd=workdir,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            creationflags=creationflags,
        )
        messages: queue.Queue[str | None] = queue.Queue()
        assert process.stdout is not None and process.stderr is not None
        reader = threading.Thread(
            target=_progress_reader, args=(process.stdout, messages), daemon=True
        )
        errors: deque[str] = deque(maxlen=30)

        def collect_errors() -> None:
            for line in process.stderr:
                errors.append(line)

        err_reader = threading.Thread(target=collect_errors, daemon=True)
        reader.start()
        err_reader.start()
        started = time.monotonic()
        peak_working_set = 0
        monitor_stop = threading.Event()
        sample_memory = resource_sampler(process.pid)

        def monitor_memory() -> None:
            nonlocal peak_working_set
            while not monitor_stop.is_set():
                peak_working_set = max(peak_working_set, sample_memory())
                monitor_stop.wait(0.1)

        memory_thread = threading.Thread(target=monitor_memory, daemon=True)
        memory_thread.start()
        last = 0.05
        try:
            while process.poll() is None:
                if cancelled.wait(0.1):
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                    raise RenderError("CANCELLED", "Render was cancelled")
                if time.monotonic() - started > MAX_RENDER_SECONDS:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                    raise RenderError("PROCESS_TIMEOUT", "Render exceeded the 15-minute limit")
                try:
                    line = messages.get(timeout=0.05)
                except queue.Empty:
                    continue
                if line and line.startswith("frame="):
                    try:
                        fraction = min(0.97, 0.05 + 0.9 * int(line.partition("=")[2]) / frames)
                        if fraction > last:
                            last = fraction
                            report_progress("RENDERING", fraction)
                    except ValueError:
                        pass
        finally:
            monitor_stop.set()
            memory_thread.join(timeout=1)
            peak_working_set = max(peak_working_set, sample_memory())
            sample_memory.close()
        reader.join(timeout=1)
        err_reader.join(timeout=1)
        if process.returncode != 0:
            diagnostic = " ".join(" ".join(errors).split())[-300:]
            raise RenderError("FFMPEG_FAILED", diagnostic or "FFmpeg render failed")
        if not partial_output.is_file() or partial_output.stat().st_size < 1024:
            raise RenderError("OUTPUT_MISSING", "FFmpeg completed without producing a valid MP4")
        report_progress("VALIDATING", 0.97)
        metadata = validate_output(partial_output, width, height, fps, frames, bool(audio_tracks))
        os.replace(partial_output, output)
        render_seconds = round(time.monotonic() - render_started, 3)
        output_bytes = output.stat().st_size
        log_event(
            20,
            "render.completed",
            job_id=str(job_id),
            profile=request.profile,
            encoder=encoder.name,
            render_seconds=render_seconds,
            output_bytes=output_bytes,
            encoder_peak_working_set_bytes=peak_working_set or None,
        )
        return {
            "relativePath": f"exports/{output.name}",
            "metadata": metadata,
            "metrics": {
                "encoder": encoder.name,
                "renderWallSeconds": render_seconds,
                "outputBytes": output_bytes,
                "encoderPeakWorkingSetBytes": peak_working_set or None,
            },
        }
    except OSError as error:
        if error.errno == errno.ENOSPC:
            log_event(40, "render.failed", job_id=str(job_id), code="DISK_SPACE_LOW")
            raise RenderError("DISK_SPACE_LOW", "Local storage ran out of free space") from error
        raise
    except AssetError as error:
        log_event(40, "render.failed", job_id=str(job_id), code="ASSET_INVALID")
        raise RenderError("ASSET_INVALID", str(error)) from error
    except RenderError as error:
        if (
            encode_started
            and error.code == "FFMPEG_FAILED"
            and encoder.name in ("h264_nvenc", "h264_qsv")
        ):
            failed_encoders = (*excluded_encoders, encoder.name)
            try:
                fallback_encoder = choose_encoder(failed_encoders)
            except RuntimeError:
                fallback_encoder = None
            if fallback_encoder is not None:
                log_event(
                    30,
                    "encoder.runtime_fallback",
                    failed_encoder=encoder.name,
                    encoder=fallback_encoder.name,
                    reason="Hardware encode failed during render",
                )
                partial_output.unlink(missing_ok=True)
                shutil.rmtree(workdir, ignore_errors=True)
                return render(
                    job_id,
                    request,
                    report_progress,
                    cancelled,
                    excluded_encoders=failed_encoders,
                    _render_started=render_started,
                )
        log_event(40, "render.failed", job_id=str(job_id), code=error.code)
        raise
    finally:
        partial_output.unlink(missing_ok=True)
        shutil.rmtree(workdir, ignore_errors=True)
