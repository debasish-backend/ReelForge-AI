import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import type { EditorManifest, EditorState, EditorTrack } from "./editor-model";
import {
  applyManifestEdit,
  captionTracksFromScript,
  captionsToSrt,
  mediaTrack,
  normalizedTracks,
  redoEditor,
  snapFrame,
  textTrack,
  textAnchor,
  undoEditor,
} from "./editor-model";
import "./editor.css";
import { API_ORIGIN } from "../api-origin";
type Asset = {
  id: string;
  displayName: string;
  kind: "video" | "image" | "audio" | "font";
  contentUrl: string;
  proxyUrl?: string | null;
  thumbnailUrl: string | null;
  metadata: { durationSeconds?: number | null };
};
type Version = {
  id: string;
  projectId: string;
  version: number;
  manifest: EditorManifest;
  createdAt: string;
};
type SaveFunction = (
  manifest: EditorManifest,
  expectedLatestVersion: number,
) => Promise<Version>;

function activeAt(track: EditorTrack, frame: number) {
  return (
    frame >= track.startFrame && frame < track.startFrame + track.durationFrames
  );
}
function trackName(track: EditorTrack, assets: Asset[]) {
  return track.type === "text"
    ? track.content || "Text"
    : (assets.find((asset) => asset.id === track.assetId)?.displayName ??
        `${track.type} clip`);
}
function formatTime(frame: number, fps: number) {
  const seconds = frame / fps;
  return `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0")}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
}
function trackFilter(track: EditorTrack): string {
  const effects = track.effects ?? [];
  const values = { brightness: 1, contrast: 1, saturation: 1 };
  for (const effect of effects)
    if (effect.type in values)
      values[effect.type as keyof typeof values] = 1 + effect.amount;
  return `brightness(${values.brightness}) contrast(${values.contrast}) saturate(${values.saturation})`;
}

function revealedText(track: EditorTrack, frame: number, fps: number): string {
  const content = track.content ?? "";
  if (track.animation !== "word-reveal" && track.animation !== "line-reveal")
    return content;
  const units =
    track.animation === "line-reveal"
      ? content.split(/(?<=\n)/u)
      : [
          ...new Intl.Segmenter(undefined, { granularity: "word" }).segment(
            content,
          ),
        ].map((segment) => segment.segment);
  const progress = Math.min(
    1,
    Math.max(
      0,
      (frame - track.startFrame) / Math.min(track.durationFrames, fps * 2),
    ),
  );
  return units
    .slice(0, Math.max(1, Math.ceil(progress * units.length)))
    .join("");
}

export function VisualEditor({
  projectId,
  version,
  assets,
  saveVersion,
  onSaved,
  onQueue,
  onAssetsChanged,
}: {
  projectId: string;
  version: Version;
  assets: Asset[];
  saveVersion: SaveFunction;
  onSaved: (version: Version) => void;
  onQueue: (profile: "preview" | "final") => void;
  onAssetsChanged: () => void;
}) {
  const [editor, setEditor] = useState<EditorState>(() => ({
    manifest: structuredClone(version.manifest),
    past: [],
    future: [],
  }));
  const [selectedId, setSelectedId] = useState<string | null>(
    version.manifest.tracks[0]?.id ?? null,
  );
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [masterVolume, setMasterVolume] = useState(0.8);
  const [saveState, setSaveState] = useState<
    "saved" | "saving" | "error" | "conflict"
  >("saved");
  const [saveMessage, setSaveMessage] = useState("");
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [dragPreview, setDragPreview] = useState<{
    id: string;
    start: number;
    duration: number;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const [captionScript, setCaptionScript] = useState("");
  const [ttsLanguage, setTtsLanguage] = useState("en_US");
  const [ttsText, setTtsText] = useState("");
  const [ttsVoices, setTtsVoices] = useState<{
    available: boolean;
    voices: Array<{
      id: string;
      name: string;
      languages: string[];
      license: string;
    }>;
    message: string | null;
  } | null>(null);
  const [ttsError, setTtsError] = useState("");
  const [ttsBusy, setTtsBusy] = useState(false);
  const [ttsVoiceId, setTtsVoiceId] = useState("");
  const [binFilter, setBinFilter] = useState<
    "all" | "video" | "image" | "audio"
  >("all");
  const duration = editor.manifest.composition.durationFrames;
  const fps = editor.manifest.composition.fps;
  const timelineRef = useRef<HTMLDivElement>(null);
  const videoRefs = useRef(new Map<string, HTMLVideoElement>());
  const audioRefs = useRef(new Map<string, HTMLAudioElement>());
  const currentEditorRef = useRef(editor);
  const expectedVersionRef = useRef(version.version);
  const savedSignatureRef = useRef(JSON.stringify(version.manifest));
  const saveBusyRef = useRef(false);
  const dragRef = useRef<{
    id: string;
    mode: "move" | "left" | "right";
    startX: number;
    start: number;
    length: number;
    source: number;
  } | null>(null);
  const playTimeRef = useRef(0);
  const dragPreviewRef = useRef<{
    id: string;
    start: number;
    duration: number;
  } | null>(null);
  const currentSignature = JSON.stringify(editor.manifest);
  const dirty = currentSignature !== savedSignatureRef.current;

  useEffect(() => {
    currentEditorRef.current = editor;
  }, [editor]);
  const commit = useCallback((next: EditorManifest) => {
    setEditor((current) => applyManifestEdit(current, next));
  }, []);
  const updateTracks = useCallback(
    (fn: (tracks: EditorTrack[]) => EditorTrack[]) => {
      const current = currentEditorRef.current.manifest;
      commit({
        ...current,
        schemaVersion: 2,
        tracks: normalizedTracks(fn(current.tracks)),
      });
    },
    [commit],
  );

  const persistLatest = useCallback(async () => {
    if (saveBusyRef.current) return;
    const snapshot = currentEditorRef.current.manifest;
    const signature = JSON.stringify(snapshot);
    if (signature === savedSignatureRef.current) return;
    saveBusyRef.current = true;
    setSaveState("saving");
    setSaveMessage("Saving changes…");
    try {
      const saved = await saveVersion(snapshot, expectedVersionRef.current);
      expectedVersionRef.current = saved.version;
      savedSignatureRef.current = signature;
      onSaved(saved);
      setSaveState("saved");
      setSaveMessage(`Saved · Version ${saved.version}`);
      if (JSON.stringify(currentEditorRef.current.manifest) !== signature)
        window.setTimeout(() => void persistLatest(), 50);
    } catch (error) {
      const failure = error as Error & { status?: number };
      setSaveState(failure.status === 409 ? "conflict" : "error");
      setSaveMessage(
        failure.status === 409
          ? "A newer version exists. Your edits are still here."
          : `Could not save: ${failure.message}`,
      );
    } finally {
      saveBusyRef.current = false;
    }
  }, [onSaved, saveVersion]);

  useEffect(() => {
    if (!dirty || saveState === "conflict") return;
    const timer = window.setTimeout(() => void persistLatest(), 800);
    return () => window.clearTimeout(timer);
  }, [currentSignature, dirty, persistLatest, saveState]);

  useEffect(() => {
    if (!playing) return;
    let request = 0;
    const tick = (time: number) => {
      if (!playTimeRef.current) playTimeRef.current = time;
      if (time - playTimeRef.current >= 1000 / fps) {
        const elapsed = Math.floor((time - playTimeRef.current) / (1000 / fps));
        playTimeRef.current += elapsed * (1000 / fps);
        setFrame((current) => {
          const next = current + elapsed;
          if (next >= duration) {
            setPlaying(false);
            return 0;
          }
          return next;
        });
      }
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(request);
      playTimeRef.current = 0;
    };
  }, [playing, fps, duration]);

  useEffect(() => {
    for (const track of editor.manifest.tracks) {
      if (track.type === "video") {
        const video = videoRefs.current.get(track.id);
        if (video && activeAt(track, frame)) {
          const target =
            ((track.sourceStartFrame ?? 0) + frame - track.startFrame) / fps;
          if (
            Number.isFinite(target) &&
            Math.abs(video.currentTime - target) > 0.18
          )
            video.currentTime = target;
          if (playing && video.paused) {
            const playback = video.play();
            if (playback && typeof playback.catch === "function")
              void playback.catch(() => undefined);
          }
          if (!playing && !video.paused) video.pause();
        }
      } else if (track.type === "audio") {
        const audio = audioRefs.current.get(track.id);
        if (audio && activeAt(track, frame)) {
          const asset = assets.find((item) => item.id === track.assetId);
          const sourceStart = (track.sourceStartFrame ?? 0) / fps;
          const elapsed = (frame - track.startFrame) / fps;
          const sourceDuration = asset?.metadata.durationSeconds ?? 0;
          const loopDuration = Math.max(0.05, sourceDuration - sourceStart);
          const target =
            sourceStart + (track.loop ? elapsed % loopDuration : elapsed);
          if (
            Number.isFinite(target) &&
            Math.abs(audio.currentTime - target) > 0.22
          )
            audio.currentTime = target;
          const clipFrame = frame - track.startFrame;
          const remainingFrames =
            track.startFrame + track.durationFrames - frame;
          const fadeIn = track.fadeInFrames
            ? Math.min(1, clipFrame / track.fadeInFrames)
            : 1;
          const fadeOut = track.fadeOutFrames
            ? Math.min(1, remainingFrames / track.fadeOutFrames)
            : 1;
          const narrationActive = editor.manifest.tracks.some(
            (item) =>
              item.type === "audio" &&
              item.role === "narration" &&
              activeAt(item, frame),
          );
          const duck =
            track.role === "music" && track.ducking && narrationActive
              ? 0.28
              : 1;
          audio.volume = muted
            ? 0
            : Math.max(
                0,
                Math.min(
                  1,
                  (track.gain ?? 1) * masterVolume * fadeIn * fadeOut * duck,
                ),
              );
          if (playing && audio.paused) {
            const playback = audio.play();
            if (playback && typeof playback.catch === "function")
              void playback.catch(() => undefined);
          }
          if (!playing && !audio.paused) audio.pause();
        } else if (audio && !audio.paused) audio.pause();
      }
    }
  }, [
    editor.manifest.tracks,
    frame,
    fps,
    playing,
    muted,
    masterVolume,
    assets,
  ]);

  const selected =
    editor.manifest.tracks.find((track) => track.id === selectedId) ?? null;
  const activeVisuals = useMemo(
    () =>
      editor.manifest.tracks
        .filter(
          (track) =>
            (track.type === "video" ||
              track.type === "image" ||
              track.type === "text") &&
            activeAt(track, frame),
        )
        .sort((a, b) => a.zIndex - b.zIndex),
    [editor.manifest.tracks, frame],
  );
  const visibleAssets = assets.filter(
    (asset) =>
      asset.kind !== "font" &&
      (binFilter === "all" || asset.kind === binFilter),
  );
  const frameWidth = timelineRef.current?.clientWidth ?? 900;

  const addAsset = (
    asset: Asset,
    role: "music" | "narration" | "effect" = "music",
  ) => {
    const created = mediaTrack(asset, fps, duration, frame);
    const track = created?.type === "audio" ? { ...created, role } : created;
    if (!track) {
      setNotice(
        "This clip does not fit at the playhead. Shorten the project or move the playhead.",
      );
      return;
    }
    updateTracks((tracks) => [...tracks, track]);
    setSelectedId(track.id);
    setNotice(`${asset.displayName} added to the timeline.`);
  };
  const addCaptions = () => {
    const tracks = captionTracksFromScript(captionScript, fps, duration, frame);
    if (!tracks.length) {
      setNotice(
        "Add up to 64 lines of script with enough sequence time for captions.",
      );
      return;
    }
    if (editor.manifest.tracks.length + tracks.length > 64) {
      setNotice("This sequence has reached its 64 layer limit.");
      return;
    }
    updateTracks((existing) => [...existing, ...tracks]);
    setSelectedId(tracks[0]!.id);
    setCaptionScript("");
  };
  const downloadSrt = () => {
    const srt = captionsToSrt(editor.manifest.tracks, fps);
    if (!srt) return;
    const url = URL.createObjectURL(
      new Blob([srt], { type: "text/plain;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${projectId}-captions.srt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    const controller = new AbortController();
    void fetch(
      `${API_ORIGIN}/api/v1/audio-studio/voices?language=${encodeURIComponent(ttsLanguage)}`,
      {
        signal: controller.signal,
      },
    )
      .then(async (response) => {
        const data = (await response.json()) as typeof ttsVoices & {
          message?: string;
        };
        if (!response.ok)
          throw new Error(
            data.message ?? "Local voice discovery is unavailable.",
          );
        setTtsVoices(data);
        setTtsVoiceId(data?.voices[0]?.id ?? "");
        setTtsError("");
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError")
          return;
        setTtsVoices(null);
        setTtsError(
          error instanceof Error
            ? error.message
            : "Local voice discovery failed.",
        );
      });
    return () => controller.abort();
  }, [ttsLanguage]);

  const generateNarration = async () => {
    setTtsBusy(true);
    setTtsError("");
    try {
      const response = await fetch(`${API_ORIGIN}/api/v1/audio-studio/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voiceId: ttsVoiceId,
          text: ttsText,
          language: ttsLanguage,
        }),
      });
      if (!response.ok) {
        const failure = (await response.json()) as { message?: string };
        throw new Error(failure.message ?? "Narration could not be generated.");
      }
      const voice = ttsVoices?.voices.find((item) => item.id === ttsVoiceId);
      const audio = await response.blob();
      const query = new URLSearchParams({
        kind: "audio",
        name: "local-narration.wav",
        license: `Piper voice: ${voice?.license ?? "license not provided"}`,
        source: "Generated locally with Piper",
      });
      const imported = await fetch(
        `${API_ORIGIN}/api/v1/assets/import?${query}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: audio,
        },
      );
      const result = (await imported.json()) as {
        asset?: Asset;
        message?: string;
      };
      if (!imported.ok || !result.asset)
        throw new Error(
          result.message ??
            "Generated audio could not be added to the library.",
        );
      onAssetsChanged();
      addAsset(result.asset, "narration");
      setTtsText("");
    } catch (error) {
      setTtsError(
        error instanceof Error ? error.message : "Narration generation failed.",
      );
    } finally {
      setTtsBusy(false);
    }
  };
  const addText = () => {
    const track = textTrack(fps, duration, frame);
    updateTracks((tracks) => [...tracks, track]);
    setSelectedId(track.id);
  };
  const changeTrack = (id: string, patch: Partial<EditorTrack>) =>
    updateTracks((tracks) =>
      tracks.map((track) => (track.id === id ? { ...track, ...patch } : track)),
    );
  const removeSelected = () => {
    if (!selected) return;
    updateTracks((tracks) =>
      tracks.filter((track) => track.id !== selected.id),
    );
    setSelectedId(null);
  };
  const splitSelected = () => {
    if (
      !selected ||
      frame <= selected.startFrame ||
      frame >= selected.startFrame + selected.durationFrames
    ) {
      setNotice("Move the playhead inside a clip before splitting it.");
      return;
    }
    const head = frame - selected.startFrame;
    const tail: EditorTrack = {
      ...selected,
      id: crypto.randomUUID(),
      startFrame: frame,
      durationFrames: selected.durationFrames - head,
      zIndex: selected.zIndex + 1,
    };
    if (tail.type !== "text")
      tail.sourceStartFrame = (tail.sourceStartFrame ?? 0) + head;
    updateTracks((tracks) => [
      ...tracks.filter((track) => track.id !== selected.id),
      { ...selected, durationFrames: head },
      tail,
    ]);
    setSelectedId(tail.id);
  };
  const moveLayer = (direction: -1 | 1) => {
    if (!selected || selected.type === "audio") return;
    const ordered = [...editor.manifest.tracks].sort(
      (a, b) => a.zIndex - b.zIndex,
    );
    const index = ordered.findIndex((track) => track.id === selected.id);
    const other = ordered[index + direction];
    if (!other || other.type === "audio") return;
    const list = [...ordered];
    [list[index], list[index + direction]] = [
      list[index + direction]!,
      list[index]!,
    ];
    updateTracks(() => list);
  };

  const startClipDrag = (
    event: ReactPointerEvent<HTMLElement>,
    track: EditorTrack,
    mode: "move" | "left" | "right",
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setSelectedId(track.id);
    dragRef.current = {
      id: track.id,
      mode,
      startX: event.clientX,
      start: track.startFrame,
      length: track.durationFrames,
      source: track.sourceStartFrame ?? 0,
    };
    const move = (pointer: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const delta = Math.round(
        ((pointer.clientX - drag.startX) / Math.max(240, frameWidth)) *
          duration,
      );
      let start = drag.start;
      let length = drag.length;
      if (drag.mode === "move")
        start = Math.max(
          0,
          Math.min(
            duration - length,
            snapFrame(drag.start + delta, [
              0,
              duration,
              frame,
              ...editor.manifest.tracks.flatMap((item) => [
                item.startFrame,
                item.startFrame + item.durationFrames,
              ]),
            ]),
          ),
        );
      if (drag.mode === "left") {
        const end = drag.start + drag.length;
        start = Math.max(
          0,
          Math.min(
            end - 1,
            snapFrame(drag.start + delta, [
              0,
              frame,
              ...editor.manifest.tracks
                .filter((item) => item.id !== drag.id)
                .flatMap((item) => [
                  item.startFrame,
                  item.startFrame + item.durationFrames,
                ]),
            ]),
          ),
        );
        length = end - start;
      }
      if (drag.mode === "right") {
        const end = Math.max(
          drag.start + 1,
          Math.min(
            duration,
            snapFrame(drag.start + drag.length + delta, [
              duration,
              frame,
              ...editor.manifest.tracks
                .filter((item) => item.id !== drag.id)
                .flatMap((item) => [
                  item.startFrame,
                  item.startFrame + item.durationFrames,
                ]),
            ]),
          ),
        );
        length = end - drag.start;
      }
      const next = { id: drag.id, start, duration: length };
      dragPreviewRef.current = next;
      setDragPreview(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const drag = dragRef.current;
      const preview = dragPreviewRef.current;
      if (drag) {
        const latest =
          preview?.id === drag.id
            ? preview
            : { id: drag.id, start: drag.start, duration: drag.length };
        updateTracks((tracks) =>
          tracks.map((item) =>
            item.id === drag.id
              ? {
                  ...item,
                  startFrame: latest.start,
                  durationFrames: latest.duration,
                  ...(drag.mode === "left" && item.type !== "text"
                    ? {
                        sourceStartFrame:
                          drag.source + latest.start - drag.start,
                      }
                    : {}),
                }
              : item,
          ),
        );
      }
      dragRef.current = null;
      dragPreviewRef.current = null;
      setDragPreview(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target instanceof HTMLElement &&
        target.matches("input,textarea,select,[contenteditable=true]");
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        setEditor((state) =>
          event.shiftKey ? redoEditor(state) : undoEditor(state),
        );
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        setEditor(redoEditor);
        return;
      }
      if (typing) return;
      if (event.code === "Space") {
        event.preventDefault();
        setPlaying((value) => !value);
      } else if (event.key.toLowerCase() === "s") splitSelected();
      else if (event.key === "Delete" || event.key === "Backspace")
        removeSelected();
      else if (event.key === "ArrowLeft")
        setFrame((value) => Math.max(0, value - (event.shiftKey ? fps : 1)));
      else if (event.key === "ArrowRight")
        setFrame((value) =>
          Math.min(duration - 1, value + (event.shiftKey ? fps : 1)),
        );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const restoreLatest = async () => {
    if (
      !window.confirm(
        "Discard the local editor changes and load the latest saved version?",
      )
    )
      return;
    try {
      const latest = (await fetch(
        `${API_ORIGIN}/api/v1/projects/${projectId}`,
      ).then((response) => response.json())) as { latestVersion: Version };
      const snapshot = latest.latestVersion;
      expectedVersionRef.current = snapshot.version;
      savedSignatureRef.current = JSON.stringify(snapshot.manifest);
      currentEditorRef.current = {
        manifest: snapshot.manifest,
        past: [],
        future: [],
      };
      setEditor(currentEditorRef.current);
      setSaveState("saved");
      setSaveMessage(`Loaded Version ${snapshot.version}`);
      onSaved(snapshot);
    } catch {
      setSaveMessage("Could not reload the latest version.");
    }
  };
  const saveMyCopy = async () => {
    try {
      const latest = (await fetch(
        `${API_ORIGIN}/api/v1/projects/${projectId}`,
      ).then((response) => response.json())) as { latestVersion: Version };
      expectedVersionRef.current = latest.latestVersion.version;
      await persistLatest();
    } catch {
      setSaveMessage(
        "Could not read the latest version. Your edits are still here.",
      );
    }
  };

  const onTimelineDrop = (event: React.DragEvent) => {
    event.preventDefault();
    const id = event.dataTransfer.getData("text/reelforge-asset");
    const asset = assets.find((item) => item.id === id);
    if (asset) addAsset(asset);
  };
  const currentFrame = (track: EditorTrack) =>
    dragPreview?.id === track.id
      ? dragPreview
      : {
          id: track.id,
          start: track.startFrame,
          duration: track.durationFrames,
        };

  return (
    <section className="studio-editor" aria-label="Visual editor">
      <header className="studio-toolbar">
        <div className="studio-title">
          <a href="/" aria-label="Back to library">
            ← Library
          </a>
          <span>
            {version.manifest.projectId === projectId
              ? "9:16 STUDIO"
              : "STUDIO"}
          </span>
        </div>
        <div className="studio-save" role="status" aria-live="polite">
          <i className={saveState} />
          {saveMessage ||
            (dirty ? "Unsaved changes" : `Saved · Version ${version.version}`)}
        </div>
        <div className="studio-actions">
          <button
            className="studio-icon-button"
            aria-label="Undo"
            title="Undo · Ctrl Z"
            disabled={!editor.past.length}
            onClick={() => setEditor(undoEditor)}
          >
            <UndoIcon />
          </button>
          <button
            className="studio-icon-button"
            aria-label="Redo"
            title="Redo · Ctrl Y"
            disabled={!editor.future.length}
            onClick={() => setEditor(redoEditor)}
          >
            <RedoIcon />
          </button>
          <button
            className="secondary"
            disabled={saveState === "saving" || dirty}
            onClick={() => onQueue("preview")}
          >
            Preview render
          </button>
          <button
            className="primary"
            disabled={
              saveState === "saving" || dirty || saveState === "conflict"
            }
            onClick={() => onQueue("final")}
          >
            Export video ↗
          </button>
        </div>
      </header>
      {saveState === "conflict" || saveState === "error" ? (
        <div className="editor-alert" role="alert">
          <span>{saveMessage}</span>
          {saveState === "error" && (
            <button className="secondary" onClick={() => void persistLatest()}>
              Retry save
            </button>
          )}
          {saveState === "conflict" && (
            <>
              <button className="secondary" onClick={() => void saveMyCopy()}>
                Save my edits as a new version
              </button>
              <button
                className="quiet-button"
                onClick={() => void restoreLatest()}
              >
                Reload saved version
              </button>
            </>
          )}
        </div>
      ) : null}
      {notice && (
        <div className="editor-notice" role="status">
          {notice}
          <button aria-label="Dismiss notice" onClick={() => setNotice("")}>
            ×
          </button>
        </div>
      )}
      <div className="studio-layout">
        <aside className="studio-bin" aria-label="Media bin">
          <div className="studio-panel-title">
            <div>
              <small>PROJECT MEDIA</small>
              <h2>Media bin</h2>
            </div>
            <button
              className="quiet-button"
              title="Refresh media"
              onClick={() => window.location.reload()}
            >
              ↻
            </button>
          </div>
          <label className="studio-filter">
            Filter media
            <select
              aria-label="Filter media"
              value={binFilter}
              onChange={(event) =>
                setBinFilter(event.target.value as typeof binFilter)
              }
            >
              <option value="all">All media</option>
              <option value="video">Video</option>
              <option value="image">Images</option>
              <option value="audio">Audio</option>
            </select>
          </label>
          <div className="studio-assets">
            {visibleAssets.map((asset) => (
              <article
                key={asset.id}
                className="studio-asset"
                draggable
                onDragStart={(event) =>
                  event.dataTransfer.setData("text/reelforge-asset", asset.id)
                }
              >
                {asset.thumbnailUrl ? (
                  <img src={`${API_ORIGIN}${asset.thumbnailUrl}`} alt="" />
                ) : (
                  <span className={`studio-asset-icon ${asset.kind}`}>
                    {asset.kind === "audio" ? "♫" : "▧"}
                  </span>
                )}
                <div>
                  <strong title={asset.displayName}>{asset.displayName}</strong>
                  <small>
                    {asset.kind}
                    {asset.metadata.durationSeconds
                      ? ` · ${asset.metadata.durationSeconds.toFixed(1)}s`
                      : ""}
                  </small>
                </div>
                <button
                  className="studio-add"
                  aria-label={`Add ${asset.displayName} to timeline`}
                  onClick={() => addAsset(asset)}
                >
                  ＋
                </button>
              </article>
            ))}
            {visibleAssets.length === 0 && (
              <p className="muted">Import media in your library first.</p>
            )}
          </div>
          <button className="studio-text-add" onClick={addText}>
            ＋ Add text layer
          </button>
          <details className="audio-script-tools">
            <summary>Captions from script</summary>
            <label>
              One caption per line
              <textarea
                aria-label="Caption script"
                maxLength={8000}
                rows={5}
                value={captionScript}
                onChange={(event) => setCaptionScript(event.target.value)}
                placeholder="Add a line for each caption…"
              />
            </label>
            <button
              className="secondary"
              onClick={addCaptions}
              disabled={!captionScript.trim()}
            >
              Add timed captions
            </button>
          </details>
          <details className="audio-script-tools">
            <summary>Optional local narration</summary>
            <label>
              Language
              <select
                aria-label="Narration language"
                value={ttsLanguage}
                onChange={(event) => setTtsLanguage(event.target.value)}
              >
                <option value="en_US">English</option>
                <option value="hi_IN">Hindi</option>
                <option value="or_IN">Odia</option>
              </select>
            </label>
            {ttsError && (
              <p role="alert" className="form-error">
                {ttsError}
              </p>
            )}
            {ttsVoices && !ttsVoices.voices.length && (
              <p role="status">
                {ttsVoices.message ??
                  "No installed Piper voice supports this language."}
              </p>
            )}
            {ttsVoices?.voices.length ? (
              <>
                <label>
                  Local voice
                  <select
                    aria-label="Piper voice"
                    value={ttsVoiceId}
                    onChange={(event) => setTtsVoiceId(event.target.value)}
                  >
                    {ttsVoices.voices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name} · {voice.languages.join(", ")} ·{" "}
                        {voice.license}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Narration text
                  <textarea
                    aria-label="Narration text"
                    maxLength={1200}
                    rows={4}
                    value={ttsText}
                    onChange={(event) => setTtsText(event.target.value)}
                  />
                </label>
                <button
                  className="secondary"
                  disabled={ttsBusy || !ttsText.trim()}
                  onClick={() => void generateNarration()}
                >
                  {ttsBusy
                    ? "Generating locally…"
                    : "Generate and add narration"}
                </button>
              </>
            ) : null}
          </details>
        </aside>

        <section className="studio-center" aria-label="Preview and timeline">
          <div className="studio-preview-head">
            <div>
              <small>LIVE PREVIEW</small>
              <h2>Canvas</h2>
            </div>
            <span className="canvas-badge">
              {editor.manifest.composition.width} ×{" "}
              {editor.manifest.composition.height} · {fps} FPS
            </span>
          </div>
          <div className="canvas-stage">
            <div
              className="preview-canvas"
              aria-label="9 by 16 video preview"
              style={{
                backgroundColor: editor.manifest.composition.backgroundColor,
              }}
            >
              {assets
                .filter((asset) => asset.kind === "font")
                .map((font) => (
                  <style
                    key={font.id}
                  >{`@font-face{font-family:"ReelFont-${font.id}";src:url("${API_ORIGIN}${font.contentUrl}") format("truetype");font-display:swap;}`}</style>
                ))}
              {activeVisuals.map((track) => {
                const asset = assets.find((item) => item.id === track.assetId);
                const src = asset
                  ? `${API_ORIGIN}${asset.proxyUrl ?? asset.contentUrl}`
                  : undefined;
                const transform = track.transform;
                const selectedFont = assets.find(
                  (item) =>
                    item.id === track.fontAssetId && item.kind === "font",
                );
                const fontFamily = selectedFont
                  ? `ReelFont-${selectedFont.id}`
                  : '"Noto Sans", "Noto Sans Devanagari", "Noto Sans Oriya", "Segoe UI", sans-serif';
                const anchor =
                  track.type === "text"
                    ? textAnchor(
                        track,
                        editor.manifest.composition.width,
                        editor.manifest.composition.height,
                      )
                    : null;
                const elapsedSeconds = Math.max(
                  0,
                  (frame - track.startFrame) / fps,
                );
                const animationStyle: CSSProperties =
                  track.type === "text" && track.animation !== "none"
                    ? {
                        animationDelay: `-${elapsedSeconds}s`,
                        animationPlayState: playing ? "running" : "paused",
                      }
                    : {};
                const transformStyle: CSSProperties =
                  track.type === "text"
                    ? {
                        left: `${(anchor?.x ?? 0.5) * 100}%`,
                        top: `${(anchor?.y ?? 0.5) * 100}%`,
                        width: `${(anchor?.maxWidth ?? 0.84) * 100}%`,
                        textAlign: track.alignment,
                        fontSize: `${((track.fontSize ?? 48) * 100) / editor.manifest.composition.height}cqh`,
                        color: track.color,
                        fontFamily,
                      }
                    : {
                        objectFit: track.fit ?? "cover",
                        transform: `translate(calc(-50% + ${((transform?.x ?? 0) + (track.effects?.find((effect) => effect.type === "pan-zoom")?.amount ?? 0) * 0.06 * Math.min(1, elapsedSeconds / (track.durationFrames / fps))) * 100}%), calc(-50% + ${(transform?.y ?? 0) * 100}%)) scale(${(transform?.scale ?? 1) * (1 + (track.effects?.find((effect) => effect.type === "pan-zoom")?.amount ?? 0) * 0.18 * Math.min(1, elapsedSeconds / (track.durationFrames / fps)))})`,
                        filter: trackFilter(track),
                        opacity:
                          1 -
                          (track.effects?.find(
                            (effect) => effect.type === "fade",
                          )?.amount ?? 0) *
                            Math.max(0, 1 - elapsedSeconds / 0.5),
                      };
                if (track.type === "text")
                  return (
                    <div
                      key={track.id}
                      className={`preview-text animation-${track.animation ?? "none"}`}
                      style={{
                        ...transformStyle,
                        ...animationStyle,
                        zIndex: track.zIndex + 1,
                      }}
                      onClick={() => setSelectedId(track.id)}
                    >
                      {revealedText(track, frame, fps)}
                    </div>
                  );
                if (!src) return null;
                return track.type === "video" ? (
                  <video
                    key={track.id}
                    ref={(node) => {
                      if (node) videoRefs.current.set(track.id, node);
                      else videoRefs.current.delete(track.id);
                    }}
                    className="preview-media"
                    src={src}
                    muted
                    playsInline
                    preload="metadata"
                    style={{ ...transformStyle, zIndex: track.zIndex }}
                    aria-label={`Preview ${asset?.displayName ?? "video"}`}
                  />
                ) : (
                  <img
                    key={track.id}
                    className="preview-media"
                    src={src}
                    alt=""
                    style={{ ...transformStyle, zIndex: track.zIndex }}
                  />
                );
              })}
              {editor.manifest.tracks
                .filter((track) => track.type === "audio")
                .map((track) => {
                  const asset = assets.find(
                    (item) => item.id === track.assetId,
                  );
                  return asset ? (
                    <audio
                      key={track.id}
                      ref={(node) => {
                        if (node) audioRefs.current.set(track.id, node);
                        else audioRefs.current.delete(track.id);
                      }}
                      src={`${API_ORIGIN}${asset.contentUrl}`}
                      preload="metadata"
                    />
                  ) : null;
                })}
              <div className="safe-guide" aria-hidden="true">
                <span>SAFE AREA</span>
              </div>
              {activeVisuals.length === 0 && (
                <div className="canvas-empty">
                  <span>▶</span>
                  <strong>Your story, frame by frame.</strong>
                  <small>Drag media here or add a text layer</small>
                </div>
              )}
            </div>
          </div>
          <div className="transport-bar">
            <div className="transport-buttons">
              <button
                className="transport-button"
                aria-label="Go to start"
                onClick={() => setFrame(0)}
              >
                ◀|
              </button>
              <button
                className="transport-play"
                aria-label={playing ? "Pause" : "Play"}
                onClick={() => setPlaying((value) => !value)}
              >
                {playing ? "Ⅱ" : "▶"}
              </button>
              <button
                className="transport-button"
                aria-label="Go to end"
                onClick={() => setFrame(duration - 1)}
              >
                |▶
              </button>
            </div>
            <span className="time-readout">
              {formatTime(frame, fps)} <i>/</i> {formatTime(duration, fps)}
            </span>
            <label className="transport-volume" title="Master preview volume">
              <span aria-hidden="true">{muted ? "◌" : "♫"}</span>
              <input
                aria-label="Master preview volume"
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={muted ? 0 : masterVolume}
                onChange={(event) => {
                  setMuted(false);
                  setMasterVolume(Number(event.target.value));
                }}
              />
              <button
                aria-label={
                  muted ? "Unmute preview audio" : "Mute preview audio"
                }
                onClick={() => setMuted((value) => !value)}
              >
                {muted ? "×" : "◖"}
              </button>
            </label>
          </div>
          <div className="frame-scrubber">
            <label htmlFor="playhead-range">Playhead</label>
            <input
              id="playhead-range"
              type="range"
              min="0"
              max={duration - 1}
              value={frame}
              onChange={(event) => setFrame(Number(event.target.value))}
            />
            <span>{frame}f</span>
          </div>

          <section className="timeline-panel" aria-label="Timeline editor">
            <div className="timeline-toolbar">
              <div>
                <small>EDIT SEQUENCE</small>
                <h2>Timeline</h2>
              </div>
              <div className="timeline-tools">
                {editor.manifest.tracks.some(
                  (track) => track.type === "text" && track.caption,
                ) && (
                  <button className="secondary" onClick={downloadSrt}>
                    Download SRT
                  </button>
                )}
                <button className="secondary" onClick={splitSelected}>
                  Split <kbd>S</kbd>
                </button>
                <button
                  className="secondary"
                  aria-label="Delete selected clip"
                  onClick={removeSelected}
                  disabled={!selected}
                >
                  Delete
                </button>
                <label title="Timeline zoom">
                  −
                  <input
                    aria-label="Timeline zoom"
                    type="range"
                    min="0.7"
                    max="2.5"
                    step="0.1"
                    value={timelineZoom}
                    onChange={(event) =>
                      setTimelineZoom(Number(event.target.value))
                    }
                  />
                  ＋
                </label>
              </div>
            </div>
            <div
              className="timeline-scroll"
              style={{ "--timeline-zoom": timelineZoom } as CSSProperties}
            >
              <div
                className="timeline-inner"
                style={{ width: `${Math.max(100, timelineZoom * 100)}%` }}
              >
                <div className="timeline-ruler">
                  <div className="track-label">TIME</div>
                  <div className="ruler-body">
                    {Array.from(
                      { length: Math.ceil(duration / (fps * 5)) + 1 },
                      (_, index) => index * 5,
                    )
                      .filter((second) => second <= duration / fps)
                      .map((second) => (
                        <button
                          key={second}
                          style={{
                            left: `${((second * fps) / duration) * 100}%`,
                          }}
                          onClick={() => setFrame(second * fps)}
                        >
                          {second}s
                        </button>
                      ))}
                  </div>
                </div>
                <div
                  className="timeline-tracks"
                  ref={timelineRef}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={onTimelineDrop}
                >
                  <div
                    className="playhead"
                    style={{ left: `${(frame / duration) * 100}%` }}
                    aria-hidden="true"
                  />
                  {normalizedTracks(editor.manifest.tracks).map((track) => {
                    const pos = currentFrame(track);
                    return (
                      <div className="timeline-track" key={track.id}>
                        <div className="track-label">
                          <span className={`track-dot track-${track.type}`} />
                          {track.type}
                        </div>
                        <div
                          className="track-lane"
                          onPointerDown={(event) => {
                            if (event.target === event.currentTarget) {
                              const rect =
                                event.currentTarget.getBoundingClientRect();
                              setFrame(
                                Math.max(
                                  0,
                                  Math.min(
                                    duration - 1,
                                    Math.round(
                                      ((event.clientX - rect.left) /
                                        rect.width) *
                                        duration,
                                    ),
                                  ),
                                ),
                              );
                            }
                          }}
                        >
                          <div
                            className={`clip-block clip-${track.type} ${track.id === selectedId ? "selected" : ""}`}
                            style={{
                              left: `${(pos.start / duration) * 100}%`,
                              width: `${Math.max(0.35, (pos.duration / duration) * 100)}%`,
                              zIndex: 2 + track.zIndex,
                              ...(track.type === "audio" &&
                              assets.find((asset) => asset.id === track.assetId)
                                ?.thumbnailUrl
                                ? {
                                    backgroundImage: `linear-gradient(#39263db8, #39263db8), url(${API_ORIGIN}${assets.find((asset) => asset.id === track.assetId)?.thumbnailUrl})`,
                                    backgroundSize: "cover",
                                    backgroundPosition: "center",
                                  }
                                : {}),
                            }}
                            onClick={() => setSelectedId(track.id)}
                            onPointerDown={(event) =>
                              startClipDrag(event, track, "move")
                            }
                            title={`${trackName(track, assets)} · ${formatTime(track.startFrame, fps)} – ${formatTime(track.startFrame + track.durationFrames, fps)}`}
                          >
                            <button
                              className="clip-handle left"
                              aria-label={`Trim start ${trackName(track, assets)}`}
                              onPointerDown={(event) =>
                                startClipDrag(event, track, "left")
                              }
                            />
                            <span>
                              {track.type === "audio"
                                ? "♫ "
                                : track.type === "text"
                                  ? "T "
                                  : "▰ "}
                              {trackName(track, assets)}
                            </span>
                            <button
                              className="clip-handle right"
                              aria-label={`Trim end ${trackName(track, assets)}`}
                              onPointerDown={(event) =>
                                startClipDrag(event, track, "right")
                              }
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {editor.manifest.tracks.length === 0 && (
                    <div className="timeline-drop-hint">
                      Drop video, image or audio here to add a clip
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className="timeline-footer">
              <span>{editor.manifest.tracks.length} layers</span>
              <span>Snapping on · Drop media to add</span>
              <span>Ctrl Z undo · Space play</span>
            </div>
          </section>
        </section>

        <aside className="studio-inspector" aria-label="Inspector">
          <div className="studio-panel-title">
            <div>
              <small>SELECTED LAYER</small>
              <h2>Inspector</h2>
            </div>
          </div>
          {selected ? (
            <div className="inspector-fields">
              <div className="inspector-selected">
                <span className={`track-dot track-${selected.type}`} />
                <div>
                  <strong>{trackName(selected, assets)}</strong>
                  <small>
                    {selected.type} · Layer {selected.zIndex + 1}
                  </small>
                </div>
              </div>
              <label>
                Start{" "}
                <span className="number-unit">
                  <input
                    aria-label="Clip start frame"
                    type="number"
                    min="0"
                    max={duration - 1}
                    value={selected.startFrame}
                    onChange={(event) =>
                      changeTrack(selected.id, {
                        startFrame: Math.max(
                          0,
                          Math.min(
                            duration - selected.durationFrames,
                            Number(event.target.value),
                          ),
                        ),
                      })
                    }
                  />
                  <small>frames</small>
                </span>
              </label>
              <label>
                Duration{" "}
                <span className="number-unit">
                  <input
                    aria-label="Clip duration frames"
                    type="number"
                    min="1"
                    max={duration - selected.startFrame}
                    value={selected.durationFrames}
                    onChange={(event) =>
                      changeTrack(selected.id, {
                        durationFrames: Math.max(
                          1,
                          Math.min(
                            duration - selected.startFrame,
                            Number(event.target.value),
                          ),
                        ),
                      })
                    }
                  />
                  <small>frames</small>
                </span>
              </label>
              {selected.type === "text" && (
                <>
                  <label>
                    Text
                    <textarea
                      aria-label="Text content"
                      maxLength={500}
                      value={selected.content ?? ""}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          content: event.target.value || " ",
                        })
                      }
                    />
                  </label>
                  <label>
                    Typeface
                    <select
                      aria-label="Typeface"
                      value={selected.fontAssetId ?? ""}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          fontAssetId: event.target.value || null,
                        })
                      }
                    >
                      <option value="">Noto Sans · default</option>
                      {assets
                        .filter((asset) => asset.kind === "font")
                        .map((font) => (
                          <option value={font.id} key={font.id}>
                            {font.displayName}
                          </option>
                        ))}
                    </select>
                  </label>
                  <div className="inspector-two">
                    <label>
                      Font size
                      <input
                        aria-label="Font size"
                        type="number"
                        min="8"
                        max="240"
                        value={selected.fontSize ?? 48}
                        onChange={(event) =>
                          changeTrack(selected.id, {
                            fontSize: Math.max(
                              8,
                              Math.min(240, Number(event.target.value)),
                            ),
                          })
                        }
                      />
                    </label>
                    <label>
                      Color
                      <input
                        aria-label="Text color"
                        type="color"
                        value={selected.color ?? "#ffffff"}
                        onChange={(event) =>
                          changeTrack(selected.id, {
                            color: event.target.value,
                          })
                        }
                      />
                    </label>
                  </div>
                  <label>
                    Alignment
                    <select
                      aria-label="Text alignment"
                      value={selected.alignment}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          alignment: event.target
                            .value as EditorTrack["alignment"],
                        })
                      }
                    >
                      <option value="left">Left</option>
                      <option value="center">Center</option>
                      <option value="right">Right</option>
                    </select>
                  </label>
                  <label>
                    Entrance
                    <select
                      aria-label="Text animation"
                      value={selected.animation}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          animation: event.target
                            .value as EditorTrack["animation"],
                        })
                      }
                    >
                      <option value="none">None</option>
                      <option value="fade-in">Fade in</option>
                      <option value="pop">Pop</option>
                      <option value="word-reveal">Reveal words</option>
                      <option value="line-reveal">Reveal lines</option>
                    </select>
                  </label>
                  <label>
                    Position X
                    <input
                      aria-label="Text position X"
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={selected.position?.x ?? 0.5}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          position: {
                            ...(selected.position ?? { x: 0.5, y: 0.5 }),
                            x: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    Position Y
                    <input
                      aria-label="Text position Y"
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={selected.position?.y ?? 0.5}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          position: {
                            ...(selected.position ?? { x: 0.5, y: 0.5 }),
                            y: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    Text box width
                    <input
                      aria-label="Text box width"
                      type="range"
                      min="0.2"
                      max="0.9"
                      step="0.01"
                      value={selected.maxWidth ?? 0.84}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          maxWidth: Number(event.target.value),
                        })
                      }
                    />
                  </label>
                </>
              )}
              {(selected.type === "image" || selected.type === "video") && (
                <>
                  <label>
                    Fit
                    <select
                      aria-label="Media fit"
                      value={selected.fit}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          fit: event.target.value as "cover" | "contain",
                        })
                      }
                    >
                      <option value="cover">Fill canvas</option>
                      <option value="contain">Fit inside</option>
                    </select>
                  </label>
                  <label>
                    Scale
                    <input
                      aria-label="Media scale"
                      type="range"
                      min="0.1"
                      max="4"
                      step="0.05"
                      value={selected.transform?.scale ?? 1}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          transform: {
                            ...(selected.transform ?? {
                              x: 0,
                              y: 0,
                              scale: 1,
                              rotation: 0,
                            }),
                            scale: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  {(selected.effects ?? []).map((effect, index) => (
                    <label key={effect.type}>
                      {effect.type}
                      <input
                        aria-label={`${effect.type} effect`}
                        type="range"
                        min={
                          ["vignette", "pan-zoom", "fade"].includes(effect.type)
                            ? "0"
                            : "-1"
                        }
                        max="1"
                        step="0.05"
                        value={effect.amount}
                        onChange={(event) =>
                          changeTrack(selected.id, {
                            effects: (selected.effects ?? []).map(
                              (item, itemIndex) =>
                                itemIndex === index
                                  ? {
                                      ...item,
                                      amount: Number(event.target.value),
                                    }
                                  : item,
                            ),
                          })
                        }
                      />
                    </label>
                  ))}
                  <div className="effect-buttons">
                    {(
                      [
                        "brightness",
                        "contrast",
                        "saturation",
                        "vignette",
                        "pan-zoom",
                        "fade",
                      ] as const
                    )
                      .filter(
                        (type) =>
                          !selected.effects?.some(
                            (effect) => effect.type === type,
                          ),
                      )
                      .map((type) => (
                        <button
                          key={type}
                          className="secondary"
                          onClick={() =>
                            changeTrack(selected.id, {
                              effects: [
                                ...(selected.effects ?? []),
                                { type, amount: 0 },
                              ],
                            })
                          }
                        >
                          ＋ {type}
                        </button>
                      ))}
                  </div>
                </>
              )}
              {selected.type === "audio" && (
                <>
                  <label>
                    Audio role
                    <select
                      aria-label="Audio role"
                      value={selected.role ?? "music"}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          role: event.target.value as
                            | "music"
                            | "narration"
                            | "effect",
                        })
                      }
                    >
                      <option value="music">Music</option>
                      <option value="narration">Narration</option>
                      <option value="effect">Sound effect</option>
                    </select>
                  </label>
                  <label>
                    Source in frame
                    <input
                      aria-label="Audio source in frame"
                      type="number"
                      min="0"
                      max={Math.round(
                        (assets.find((asset) => asset.id === selected.assetId)
                          ?.metadata.durationSeconds ?? 0) * fps,
                      )}
                      value={selected.sourceStartFrame ?? 0}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          sourceStartFrame: Math.max(
                            0,
                            Math.min(
                              Math.round(
                                (assets.find(
                                  (asset) => asset.id === selected.assetId,
                                )?.metadata.durationSeconds ?? 0) * fps,
                              ),
                              Number(event.target.value),
                            ),
                          ),
                        })
                      }
                    />
                  </label>
                  <label className="audio-check">
                    <input
                      aria-label="Loop audio clip"
                      type="checkbox"
                      checked={selected.loop ?? false}
                      onChange={(event) =>
                        changeTrack(selected.id, { loop: event.target.checked })
                      }
                    />
                    Loop to fill the clip
                  </label>
                  {(selected.role ?? "music") === "music" && (
                    <label className="audio-check">
                      <input
                        aria-label="Duck music under narration"
                        type="checkbox"
                        checked={selected.ducking ?? false}
                        onChange={(event) =>
                          changeTrack(selected.id, {
                            ducking: event.target.checked,
                          })
                        }
                      />
                      Lower music under narration
                    </label>
                  )}
                  <label>
                    Clip volume
                    <input
                      aria-label="Clip volume"
                      type="range"
                      min="0"
                      max="4"
                      step="0.05"
                      value={selected.gain ?? 1}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          gain: Number(event.target.value),
                        })
                      }
                    />
                  </label>
                  <label>
                    Fade in
                    <input
                      aria-label="Audio fade in"
                      type="number"
                      min="0"
                      max={selected.durationFrames}
                      value={selected.fadeInFrames ?? 0}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          fadeInFrames: Math.max(
                            0,
                            Math.min(
                              selected.durationFrames,
                              Number(event.target.value),
                            ),
                          ),
                        })
                      }
                    />
                  </label>
                  <label>
                    Fade out
                    <input
                      aria-label="Audio fade out"
                      type="number"
                      min="0"
                      max={selected.durationFrames}
                      value={selected.fadeOutFrames ?? 0}
                      onChange={(event) =>
                        changeTrack(selected.id, {
                          fadeOutFrames: Math.max(
                            0,
                            Math.min(
                              selected.durationFrames,
                              Number(event.target.value),
                            ),
                          ),
                        })
                      }
                    />
                  </label>
                </>
              )}
              <div className="layer-actions">
                <button
                  className="secondary"
                  onClick={() => moveLayer(-1)}
                  disabled={selected.type === "audio" || selected.zIndex === 0}
                >
                  ↓ Send backward
                </button>
                <button
                  className="secondary"
                  onClick={() => moveLayer(1)}
                  disabled={
                    selected.type === "audio" ||
                    selected.zIndex >= editor.manifest.tracks.length - 1
                  }
                >
                  ↑ Bring forward
                </button>
              </div>
              <button className="danger-button" onClick={removeSelected}>
                Delete layer
              </button>
            </div>
          ) : (
            <p className="inspector-empty">
              Select a clip on the timeline to edit its timing and appearance.
            </p>
          )}
          <div className="composition-controls">
            <h3>Sequence</h3>
            <label>
              Length
              <select
                aria-label="Sequence length"
                value={Math.round(duration / fps)}
                onChange={(event) => {
                  const nextDuration = Number(event.target.value) * fps;
                  const manifest = currentEditorRef.current.manifest;
                  const tracks = manifest.tracks.map((track) => {
                    const startFrame = Math.min(
                      track.startFrame,
                      nextDuration - 1,
                    );
                    return {
                      ...track,
                      startFrame,
                      durationFrames: Math.max(
                        1,
                        Math.min(
                          track.durationFrames,
                          nextDuration - startFrame,
                        ),
                      ),
                    };
                  });
                  commit({
                    ...manifest,
                    composition: {
                      ...manifest.composition,
                      durationFrames: nextDuration,
                    },
                    tracks,
                  });
                  setFrame((value) => Math.min(value, nextDuration - 1));
                }}
              >
                <option value="5">5 seconds</option>
                <option value="10">10 seconds</option>
                <option value="15">15 seconds</option>
                <option value="20">20 seconds</option>
                <option value="30">30 seconds</option>
                <option value="45">45 seconds</option>
                <option value="60">60 seconds</option>
              </select>
            </label>
            <label>
              Frame rate
              <select
                aria-label="Sequence frame rate"
                value={fps}
                onChange={(event) => {
                  const nextFps = Number(event.target.value);
                  const ratio = nextFps / fps;
                  const manifest = currentEditorRef.current.manifest;
                  const tracks = manifest.tracks.map((track) => ({
                    ...track,
                    startFrame: Math.round(track.startFrame * ratio),
                    durationFrames: Math.max(
                      1,
                      Math.round(track.durationFrames * ratio),
                    ),
                    ...(track.type === "text"
                      ? {}
                      : {
                          sourceStartFrame: Math.round(
                            (track.sourceStartFrame ?? 0) * ratio,
                          ),
                        }),
                    ...(track.type === "audio"
                      ? {
                          fadeInFrames: Math.round(
                            (track.fadeInFrames ?? 0) * ratio,
                          ),
                          fadeOutFrames: Math.round(
                            (track.fadeOutFrames ?? 0) * ratio,
                          ),
                        }
                      : {}),
                  }));
                  commit({
                    ...manifest,
                    composition: {
                      ...manifest.composition,
                      fps: nextFps,
                      durationFrames: Math.round(
                        manifest.composition.durationFrames * ratio,
                      ),
                    },
                    tracks,
                  });
                  setFrame((value) => Math.round(value * ratio));
                }}
              >
                <option value="24">24 fps</option>
                <option value="25">25 fps</option>
                <option value="30">30 fps</option>
                <option value="50">50 fps</option>
                <option value="60">60 fps</option>
              </select>
            </label>
          </div>
          <button
            className="studio-save-now"
            disabled={!dirty || saveState === "saving"}
            onClick={() => void persistLatest()}
          >
            {saveState === "saving" ? "Saving…" : "Save now"}
          </button>
        </aside>
      </div>
    </section>
  );
}

function UndoIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 14 4 9l5-5M4 9h9a7 7 0 0 1 0 14h-2" />
    </svg>
  );
}
function RedoIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m15 14 5-5-5-5m5 5h-9a7 7 0 0 0 0 14h2" />
    </svg>
  );
}
