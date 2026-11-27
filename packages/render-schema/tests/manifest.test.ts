import { describe, expect, it } from "vitest";
import { inspectManifest } from "../src/index.js";
import valid from "../../../templates/sample-manifest.json" with { type: "json" };
import invalid from "../../../templates/fixtures/invalid-manifest.json" with { type: "json" };

describe("render manifest v1", () => {
  it("accepts the sample fixture", () =>
    expect(inspectManifest(valid)).toEqual({ valid: true }));
  it("rejects out-of-range and unknown values", () =>
    expect(inspectManifest(invalid).valid).toBe(false));
});

describe("render manifest v2", () => {
  it("accepts cinematic effects and rejects them in v1", () => {
    const manifest = structuredClone(valid) as Record<string, any>;
    manifest.schemaVersion = 2;
    manifest.composition.backgroundColor = "#152638";
    manifest.tracks[0].animation = "word-reveal";
    expect(inspectManifest(manifest)).toEqual({ valid: true });
    manifest.schemaVersion = 1;
    expect(inspectManifest(manifest).valid).toBe(false);
  });
  it("rejects unknown effects", () => {
    const manifest = structuredClone(valid) as Record<string, any>;
    manifest.schemaVersion = 2;
    manifest.tracks.push({
      id: crypto.randomUUID(),
      type: "image",
      zIndex: 1,
      startFrame: 0,
      durationFrames: 100,
      assetId: crypto.randomUUID(),
      sourceStartFrame: 0,
      fit: "cover",
      transform: { x: 0, y: 0, scale: 1, rotation: 0 },
      effects: [{ type: "blur", amount: 0.5 }],
    });
    expect(inspectManifest(manifest).valid).toBe(false);
  });
  it("requires explicit effect amounts", () => {
    const manifest = structuredClone(valid) as Record<string, any>;
    manifest.schemaVersion = 2;
    manifest.tracks.push({
      id: crypto.randomUUID(),
      type: "image",
      zIndex: 1,
      startFrame: 0,
      durationFrames: 100,
      assetId: crypto.randomUUID(),
      sourceStartFrame: 0,
      fit: "cover",
      transform: { x: 0, y: 0, scale: 1, rotation: 0 },
      effects: [{ type: "vignette" }],
    });
    expect(inspectManifest(manifest).valid).toBe(false);
  });
  it("accepts layered audio controls and caption tracks only in manifest v2", () => {
    const manifest = structuredClone(valid) as Record<string, any>;
    manifest.schemaVersion = 2;
    manifest.tracks.push({
      id: crypto.randomUUID(),
      type: "audio",
      zIndex: 1,
      startFrame: 0,
      durationFrames: 450,
      assetId: crypto.randomUUID(),
      sourceStartFrame: 0,
      gain: 1,
      fadeInFrames: 0,
      fadeOutFrames: 0,
      loop: true,
      role: "music",
      ducking: true,
    });
    const caption = structuredClone(manifest.tracks[0]);
    caption.id = crypto.randomUUID();
    caption.zIndex = 2;
    caption.caption = true;
    manifest.tracks.push(caption);
    expect(inspectManifest(manifest).valid).toBe(true);
    manifest.schemaVersion = 1;
    expect(inspectManifest(manifest).valid).toBe(false);
  });
});
