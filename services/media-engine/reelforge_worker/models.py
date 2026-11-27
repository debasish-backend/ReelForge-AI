from typing import Annotated, Literal
from uuid import UUID
import json

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Composition(StrictModel):
    width: int = Field(ge=144, le=2160)
    height: int = Field(ge=256, le=3840)
    fps: Literal[24, 25, 30, 50, 60]
    durationFrames: int = Field(ge=120, le=1800)
    backgroundColor: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class ExportSettings(StrictModel):
    format: Literal["mp4"]
    videoCodec: Literal["libx264"]
    pixelFormat: Literal["yuv420p"]
    faststart: Literal[True]
    audioCodec: Literal["aac"] | None = None


class TrackBase(StrictModel):
    id: UUID
    zIndex: int = Field(ge=0, le=63)
    startFrame: int = Field(ge=0)
    durationFrames: int = Field(ge=1)


class Transform(StrictModel):
    x: float = Field(ge=-1, le=1)
    y: float = Field(ge=-1, le=1)
    scale: float = Field(ge=0.1, le=4)
    rotation: float = Field(ge=-180, le=180)


class Effect(StrictModel):
    type: Literal["brightness", "contrast", "saturation", "vignette", "pan-zoom", "fade"]
    amount: float = Field(ge=-1, le=1)

    @model_validator(mode="after")
    def positive_cinematic_amount(self) -> "Effect":
        if self.type in ("vignette", "pan-zoom", "fade") and self.amount < 0:
            raise ValueError("Cinematic effect amount must be between 0 and 1")
        return self


class VisualTrack(TrackBase):
    type: Literal["video", "image"]
    assetId: UUID
    sourceStartFrame: int = Field(ge=0)
    fit: Literal["cover", "contain"]
    transform: Transform
    effects: list[Effect] = Field(max_length=8)


class TextPosition(StrictModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class TextTrack(TrackBase):
    type: Literal["text"]
    content: str = Field(min_length=1, max_length=500)
    fontAssetId: UUID | None
    fontSize: int = Field(ge=8, le=240)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    alignment: Literal["left", "center", "right"]
    position: TextPosition
    maxWidth: float = Field(gt=0, le=1)
    animation: Literal["none", "fade-in", "pop", "word-reveal", "line-reveal"]
    caption: bool = False


class AudioTrack(TrackBase):
    type: Literal["audio"]
    assetId: UUID
    sourceStartFrame: int = Field(ge=0)
    gain: float = Field(ge=0, le=4)
    fadeInFrames: int = Field(ge=0)
    fadeOutFrames: int = Field(ge=0)
    loop: bool = False
    role: Literal["music", "narration", "effect"] = "music"
    ducking: bool = False


Track = Annotated[VisualTrack | TextTrack | AudioTrack, Field(discriminator="type")]


class RenderManifest(StrictModel):
    schemaVersion: Literal[1, 2]
    projectId: UUID
    composition: Composition
    tracks: list[Track] = Field(max_length=64)
    export: ExportSettings

    @model_validator(mode="after")
    def effects_require_v2(self) -> "RenderManifest":
        if self.schemaVersion == 1:
            if self.composition.backgroundColor is not None:
                raise ValueError("Background color requires manifest schema version 2")
            for track in self.tracks:
                if isinstance(track, VisualTrack) and any(
                    effect.type in ("vignette", "pan-zoom", "fade") for effect in track.effects
                ):
                    raise ValueError("Cinematic effects require manifest schema version 2")
                if isinstance(track, TextTrack) and track.animation in (
                    "word-reveal",
                    "line-reveal",
                ):
                    raise ValueError("Text reveal requires manifest schema version 2")
                if isinstance(track, TextTrack) and track.caption:
                    raise ValueError("Caption tracks require manifest schema version 2")
                if isinstance(track, AudioTrack) and (
                    track.loop or track.role != "music" or track.ducking
                ):
                    raise ValueError("Advanced audio controls require manifest schema version 2")
        return self


class ResolvedAsset(StrictModel):
    relativePath: str = Field(min_length=1, max_length=512)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class RenderRequest(StrictModel):
    manifest: RenderManifest
    resolvedAssets: dict[UUID, ResolvedAsset] = Field(default_factory=dict, max_length=64)
    profile: Literal["preview", "final"] = "preview"


class RenderJobStatus(StrictModel):
    jobId: UUID
    requestHash: str | None = None
    status: Literal["PREPARING", "RENDERING", "VALIDATING", "COMPLETED", "FAILED", "CANCELLED"]
    progress: float = Field(ge=0, le=1)
    sequence: int = Field(ge=0)
    output: str | None = None
    error: dict[str, str] | None = None


def validate_manifest(value: object) -> RenderManifest:
    """Parse and validate a versioned render manifest without coercing input types."""
    return RenderManifest.model_validate_json(json.dumps(value), strict=True)
