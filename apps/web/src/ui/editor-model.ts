export type TrackKind = "video" | "image" | "audio" | "text";

export type EditorTrack = {
  id: string;
  type: TrackKind;
  zIndex: number;
  startFrame: number;
  durationFrames: number;
  assetId?: string;
  sourceStartFrame?: number;
  fit?: "cover" | "contain";
  transform?: { x: number; y: number; scale: number; rotation: number };
  effects?: Array<{
    type: "brightness" | "contrast" | "saturation";
    amount: number;
  }>;
  content?: string;
  fontAssetId?: string | null;
  fontSize?: number;
  color?: string;
  alignment?: "left" | "center" | "right";
  position?: { x: number; y: number };
  maxWidth?: number;
  animation?: "none" | "fade-in" | "pop";
  gain?: number;
  fadeInFrames?: number;
  fadeOutFrames?: number;
};

export type EditorManifest = {
  schemaVersion: 1;
  projectId: string;
  composition: {
    width: number;
    height: number;
    fps: number;
    durationFrames: number;
  };
  tracks: EditorTrack[];
  export: {
    format: "mp4";
    videoCodec: "libx264";
    pixelFormat: "yuv420p";
    faststart: true;
    audioCodec?: "aac";
  };
};

export type EditorState = {
  manifest: EditorManifest;
  past: EditorManifest[];
  future: EditorManifest[];
};

export function createEditorState(manifest: EditorManifest): EditorState {
  return { manifest: structuredClone(manifest), past: [], future: [] };
}

export function applyManifestEdit(
  state: EditorState,
  manifest: EditorManifest,
): EditorState {
  return {
    manifest,
    past: [...state.past.slice(-79), state.manifest],
    future: [],
  };
}

export function undoEditor(state: EditorState): EditorState {
  if (!state.past.length) return state;
  const previous = state.past[state.past.length - 1]!;
  return {
    manifest: previous,
    past: state.past.slice(0, -1),
    future: [state.manifest, ...state.future],
  };
}

export function redoEditor(state: EditorState): EditorState {
  if (!state.future.length) return state;
  const next = state.future[0]!;
  return {
    manifest: next,
    past: [...state.past.slice(-79), state.manifest],
    future: state.future.slice(1),
  };
}

export function snapFrame(
  frame: number,
  candidates: number[],
  tolerance = 6,
): number {
  const nearest = candidates.reduce<number | null>((best, candidate) => {
    if (Math.abs(candidate - frame) > tolerance) return best;
    return best === null || Math.abs(candidate - frame) < Math.abs(best - frame)
      ? candidate
      : best;
  }, null);
  return nearest ?? frame;
}

export function mediaTrack(
  asset: {
    id: string;
    kind: string;
    metadata: { durationSeconds?: number | null };
  },
  fps: number,
  compositionFrames: number,
  startFrame = 0,
): EditorTrack | null {
  if (
    asset.kind !== "video" &&
    asset.kind !== "image" &&
    asset.kind !== "audio"
  )
    return null;
  const availableFrames =
    asset.kind === "image" || !asset.metadata.durationSeconds
      ? compositionFrames - startFrame
      : Math.max(1, Math.round(asset.metadata.durationSeconds * fps));
  const durationFrames = Math.min(
    compositionFrames - startFrame,
    availableFrames,
  );
  if (durationFrames < 1) return null;
  const base = {
    id: crypto.randomUUID(),
    type: asset.kind as TrackKind,
    zIndex: 0,
    startFrame,
    durationFrames,
    assetId: asset.id,
    sourceStartFrame: 0,
  };
  if (asset.kind === "audio")
    return { ...base, gain: 1, fadeInFrames: 0, fadeOutFrames: 0 };
  return {
    ...base,
    fit: "cover",
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    effects: [],
  };
}

export function textTrack(
  fps: number,
  compositionFrames: number,
  startFrame = 0,
): EditorTrack {
  return {
    id: crypto.randomUUID(),
    type: "text",
    zIndex: 0,
    startFrame,
    durationFrames: Math.min(compositionFrames - startFrame, fps * 5),
    content: "Your story starts here",
    fontAssetId: null,
    fontSize: 48,
    color: "#ffffff",
    alignment: "center",
    position: { x: 0.5, y: 0.76 },
    maxWidth: 0.72,
    animation: "none",
  };
}

export function normalizedTracks(tracks: EditorTrack[]): EditorTrack[] {
  return [...tracks]
    .sort((a, b) => a.zIndex - b.zIndex || a.startFrame - b.startFrame)
    .map((track, zIndex) => ({ ...track, zIndex }));
}

export function textAnchor(track: EditorTrack, width: number, height: number) {
  const margin = width * 0.08;
  const maxWidth = Math.min(
    width * (track.maxWidth ?? 0.84),
    width - margin * 2,
  );
  const align = { left: 0, center: 0.5, right: 1 }[track.alignment ?? "center"];
  const position = track.position ?? { x: 0.5, y: 0.5 };
  const x = Math.max(
    margin + maxWidth * align,
    Math.min(width - margin - maxWidth * (1 - align), position.x * width),
  );
  const fontSize = Math.max(
    8,
    Math.round(((track.fontSize ?? 48) * height) / 640),
  );
  const charsPerLine = Math.max(1, Math.floor(maxWidth / (fontSize * 0.55)));
  const lines = Math.max(
    1,
    Math.ceil((track.content ?? "").length / charsPerLine),
  );
  const layerHeight = Math.min(
    height * 0.5,
    Math.max(fontSize * 2, Math.round(fontSize * 1.65 * lines)),
  );
  const y = Math.max(
    height * 0.12,
    Math.min(height * 0.88 - layerHeight, position.y * height),
  );
  return { x: x / width, y: y / height, maxWidth: maxWidth / width };
}
