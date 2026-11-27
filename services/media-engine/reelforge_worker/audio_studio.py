"""Optional offline Piper voice discovery and bounded speech synthesis."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

from .paths import storage_root

MAX_TTS_CHARS = 1200
MAX_TTS_BYTES = 32 * 1024 * 1024
MAX_VOICE_MODEL_BYTES = 512 * 1024 * 1024
TTS_TIMEOUT_SECONDS = 120


class VoiceError(ValueError):
    def __init__(self, code: str, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


class SpeechRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    voiceId: str = Field(min_length=1, max_length=160, pattern=r"^[\w.-]+$")
    text: str = Field(min_length=1, max_length=MAX_TTS_CHARS)
    language: str = Field(min_length=2, max_length=16, pattern=r"^[A-Za-z0-9_-]+$")


@dataclass(frozen=True)
class Voice:
    voice_id: str
    model_path: Path
    name: str
    languages: tuple[str, ...]
    license: str

    def public(self) -> dict[str, object]:
        return {
            "id": self.voice_id,
            "name": self.name,
            "languages": list(self.languages),
            "license": self.license,
            "provider": "Piper",
        }


def _piper_executable() -> str | None:
    configured = os.environ.get("PIPER_EXECUTABLE")
    if configured:
        path = Path(configured)
        if path.is_absolute() and path.is_file():
            return str(path)
        return shutil.which(configured)
    return shutil.which("piper")


def discover_voices(language: str | None = None) -> dict[str, object]:
    root = storage_root() / "voices"
    executable = _piper_executable()
    voices: list[Voice] = []
    if root.is_dir() and executable:
        for model in sorted(root.glob("*.onnx"))[:200]:
            try:
                resolved = model.resolve(strict=True)
                resolved.relative_to(root.resolve(strict=True))
                if model.stat().st_size > MAX_VOICE_MODEL_BYTES:
                    continue
                metadata_path = model.with_suffix(model.suffix + ".json")
                metadata_path.resolve(strict=True).relative_to(root.resolve(strict=True))
                if metadata_path.stat().st_size > 1_000_000:
                    continue
                metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                language_data = metadata.get("language", {})
                lang = language_data.get("code") if isinstance(language_data, dict) else None
                languages = (str(lang),) if lang else ()
                license_file = model.with_suffix(".LICENSE")
                license_name = metadata.get("license")
                if license_file.is_file():
                    license_file.resolve(strict=True).relative_to(root.resolve(strict=True))
                if license_file.is_file() and license_file.stat().st_size <= 20_000:
                    license_name = license_file.read_text(encoding="utf-8").strip()[:200]
                voices.append(
                    Voice(
                        voice_id=model.stem,
                        model_path=resolved,
                        name=str(language_data.get("name_native") or model.stem),
                        languages=languages,
                        license=str(license_name or "License metadata not provided"),
                    )
                )
            except (OSError, ValueError, json.JSONDecodeError, TypeError):
                continue
    if language:
        requested = language.replace("-", "_").casefold()
        voices = [
            voice
            for voice in voices
            if any(
                requested == candidate.casefold()
                or requested.split("_")[0] == candidate.casefold().split("_")[0]
                for candidate in voice.languages
            )
        ]
    return {
        "available": bool(executable),
        "provider": "Piper",
        "voices": [voice.public() for voice in voices],
        "message": None
        if executable
        else "Piper is not installed. Install Piper and place licensed voice models in storage/voices.",
    }


def _voice_by_id(voice_id: str) -> Voice:
    if not _piper_executable():
        raise VoiceError(
            "TTS_UNAVAILABLE",
            "Piper is not installed. Install Piper and add a licensed voice model to storage/voices.",
            503,
        )
    root = storage_root() / "voices"
    catalog = discover_voices()
    if not catalog["available"]:
        raise VoiceError("TTS_UNAVAILABLE", str(catalog["message"]), 503)
    available_ids = {
        str(item["id"]) for item in catalog["voices"] if isinstance(item, dict) and "id" in item
    }
    if voice_id not in available_ids:
        raise VoiceError("VOICE_UNAVAILABLE", "The selected local Piper voice is unavailable", 404)
    for path in sorted(root.glob("*.onnx"))[:200]:
        if path.stem == voice_id:
            resolved_root = root.resolve(strict=True)
            resolved_model = path.resolve(strict=True)
            resolved_model.relative_to(resolved_root)
            if path.stat().st_size > MAX_VOICE_MODEL_BYTES:
                raise VoiceError("VOICE_TOO_LARGE", "The local voice model exceeds 512 MiB")
            metadata_path = path.with_suffix(path.suffix + ".json")
            metadata_path.resolve(strict=True).relative_to(resolved_root)
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            language_data = metadata.get("language", {})
            license_file = path.with_suffix(".LICENSE")
            license_name = metadata.get("license") or "License metadata not provided"
            if license_file.is_file() and license_file.stat().st_size <= 20_000:
                license_file.resolve(strict=True).relative_to(resolved_root)
                license_name = license_file.read_text(encoding="utf-8").strip()[:200]
            code = language_data.get("code") if isinstance(language_data, dict) else None
            return Voice(
                voice_id=path.stem,
                model_path=resolved_model,
                name=str(language_data.get("name_native") or path.stem),
                languages=(str(code),) if code else (),
                license=str(license_name),
            )
    raise VoiceError("VOICE_UNAVAILABLE", "The selected local Piper voice is unavailable", 404)


def synthesize(request: SpeechRequest) -> bytes:
    voice = _voice_by_id(request.voiceId)
    requested = request.language.replace("-", "_").casefold()
    if not any(
        requested == candidate.casefold()
        or requested.split("_")[0] == candidate.casefold().split("_")[0]
        for candidate in voice.languages
    ):
        raise VoiceError(
            "VOICE_LANGUAGE_UNSUPPORTED",
            f"The selected voice does not declare support for {request.language}.",
        )
    executable = _piper_executable()
    if not executable:
        raise VoiceError("TTS_UNAVAILABLE", "Piper is not installed", 503)
    root = storage_root()
    temp_root = root / "temp"
    temp_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="piper-", dir=temp_root) as temporary:
        output = Path(temporary) / "speech.wav"
        try:
            process = subprocess.run(
                [executable, "--model", str(voice.model_path), "--output_file", str(output)],
                input=request.text.strip().encode("utf-8"),
                capture_output=True,
                timeout=TTS_TIMEOUT_SECONDS,
                check=False,
                cwd=temporary,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired as error:
            raise VoiceError(
                "TTS_TIMEOUT", "Local narration exceeded the 120 second limit", 422
            ) from error
        except OSError as error:
            raise VoiceError(
                "TTS_UNAVAILABLE", "Could not start the configured Piper executable", 503
            ) from error
        if process.returncode != 0 or not output.is_file():
            raise VoiceError("TTS_FAILED", "Piper could not synthesize narration from this text")
        if output.stat().st_size > MAX_TTS_BYTES:
            raise VoiceError("TTS_OUTPUT_TOO_LARGE", "Generated narration exceeds 32 MiB")
        try:
            probe = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=codec_type,duration",
                    "-of",
                    "json",
                    str(output),
                ],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            details = json.loads(probe.stdout) if probe.returncode == 0 else {}
            streams = details.get("streams", [])
            duration = float(streams[0].get("duration", 0)) if streams else 0
            if (
                len(streams) != 1
                or streams[0].get("codec_type") != "audio"
                or not 0 < duration <= TTS_TIMEOUT_SECONDS
            ):
                raise ValueError("Audio output does not contain one bounded audio stream")
        except (
            OSError,
            subprocess.TimeoutExpired,
            json.JSONDecodeError,
            TypeError,
            ValueError,
        ) as error:
            raise VoiceError(
                "TTS_OUTPUT_INVALID", "Piper did not produce valid bounded audio"
            ) from error
        return output.read_bytes()
