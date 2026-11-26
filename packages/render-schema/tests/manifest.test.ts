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
