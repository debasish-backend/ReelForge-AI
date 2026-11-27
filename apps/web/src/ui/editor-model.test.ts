import { describe, expect, it } from "vitest";
import {
  applyManifestEdit,
  captionTracksFromScript,
  captionsToSrt,
  createEditorState,
  mediaTrack,
  redoEditor,
  snapFrame,
  textTrack,
  textAnchor,
  undoEditor,
} from "./editor-model";

const manifest = {
  schemaVersion: 1 as const,
  projectId: "018f7f5a-3b2c-7abc-8def-0123456789ab",
  composition: { width: 360, height: 640, fps: 30, durationFrames: 450 },
  tracks: [],
  export: {
    format: "mp4" as const,
    videoCodec: "libx264" as const,
    pixelFormat: "yuv420p" as const,
    faststart: true as const,
  },
};

describe("timeline editing model", () => {
  it("creates bounded media and text clips at the playhead", () => {
    const clip = mediaTrack(
      { id: "asset", kind: "video", metadata: { durationSeconds: 3 } },
      30,
      450,
      60,
    );
    expect(clip).toMatchObject({
      type: "video",
      startFrame: 60,
      durationFrames: 90,
      sourceStartFrame: 0,
    });
    expect(
      mediaTrack(
        { id: "audio", kind: "audio", metadata: { durationSeconds: 3 } },
        30,
        450,
        450,
      ),
    ).toBeNull();
    expect(textTrack(30, 450, 60)).toMatchObject({
      type: "text",
      startFrame: 60,
      durationFrames: 150,
      content: "Your story starts here",
    });
  });

  it("snaps close frame positions and preserves undo/redo history", () => {
    expect(snapFrame(98, [0, 100, 250])).toBe(100);
    expect(snapFrame(90, [100])).toBe(90);
    const first = createEditorState(manifest);
    const secondManifest = { ...manifest, tracks: [textTrack(30, 450)] };
    const second = applyManifestEdit(first, secondManifest);
    expect(undoEditor(second).manifest.tracks).toHaveLength(0);
    expect(redoEditor(undoEditor(second)).manifest.tracks).toHaveLength(1);
  });

  it("uses renderer text anchors and its safe-area clamps in the browser preview", () => {
    const track = {
      ...textTrack(30, 450),
      content: "OK",
      position: { x: 0.25, y: 0.75 },
      maxWidth: 0.3,
    };
    const anchor = textAnchor(track, 360, 640);
    expect(anchor).toMatchObject({
      x: 0.25,
      maxWidth: 0.3,
    });
    expect(anchor.y).toBeCloseTo(0.73, 3);
    const wideTrack = { ...track, maxWidth: 0.84 };
    expect(textAnchor(wideTrack, 360, 640).x).toBe(0.5);
  });

  it("creates weighted, editable caption tracks and exports their manifest timing as SRT", () => {
    const captions = captionTracksFromScript(
      "First short line\nA much longer second caption",
      30,
      450,
      0,
    );
    expect(captions).toHaveLength(2);
    expect(captions[0]).toMatchObject({
      type: "text",
      caption: true,
      startFrame: 0,
    });
    expect(captions[1]!.startFrame).toBeGreaterThan(captions[0]!.startFrame);
    expect(captionsToSrt(captions, 30)).toBe(
      "1\n00:00:00,000 --> 00:00:05,600\nFirst short line\n\n2\n00:00:05,600 --> 00:00:15,000\nA much longer second caption",
    );
    expect(captionTracksFromScript("line\n".repeat(65), 30, 450)).toEqual([]);
  });

  it("defaults audio tracks to music with explicit editable mix controls", () => {
    expect(
      mediaTrack(
        { id: "music", kind: "audio", metadata: { durationSeconds: 8 } },
        30,
        450,
      ),
    ).toMatchObject({
      type: "audio",
      gain: 1,
      loop: false,
      role: "music",
      ducking: false,
    });
  });
});
