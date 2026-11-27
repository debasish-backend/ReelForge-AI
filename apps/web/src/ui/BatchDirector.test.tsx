import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BatchDirector } from "./BatchDirector";

const reelId = "test-reel";
const input = {
  topic: "Morning focus",
  language: "English",
  hook: "Start with one goal",
  caption: "Focus on what matters",
  hashtags: ["#focus"],
  scenes: [
    {
      text: "Write one priority",
      visualKeywords: ["notebook"],
      durationSeconds: 5,
    },
  ],
};
const plan = {
  templateSlug: "ancient-wisdom",
  totalFrames: 150,
  scenes: [{ ...input.scenes[0], startFrame: 0, durationFrames: 150 }],
  directorNotes: [
    "Selected a suitable template.",
    "Distributed timing across one scene.",
  ],
};
const batch = {
  id: "018f7f5a-3b2c-7abc-8def-0123456789ab",
  name: "Review batch",
  profile: "preview",
  status: "DRAFT",
  counts: {
    total: 1,
    ready: 1,
    invalid: 0,
    queued: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  },
  items: [
    {
      id: "row-1",
      rowNumber: 1,
      reelId,
      status: "READY",
      input,
      plan,
      errors: [],
      progress: 0,
      export: null,
    },
  ],
};

describe("BatchDirector", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("previews, saves a draft, and only enqueues after explicit review action", async () => {
    const calls: Array<{ path: string; method: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (inputUrl: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(inputUrl));
        const method = init?.method ?? "GET";
        const path = url.pathname.replace("/api/v1", "");
        calls.push({ path, method });
        let payload: unknown = [];
        if (path === "/batches/preview")
          payload = {
            rows: [{ ...batch.items[0], rowNumber: 1 }],
            validCount: 1,
            invalidCount: 0,
            maxRows: 100,
          };
        if (path === "/batches" && method === "POST") payload = batch;
        if (path === `/batches/${batch.id}`) payload = batch;
        if (path === `/batches/${batch.id}/enqueue`)
          payload = {
            outcomes: [{ reelId, queued: true }],
            batch: { ...batch, status: "QUEUED" },
          };
        return { ok: true, status: 200, json: async () => payload };
      }),
    );
    render(<BatchDirector onBack={() => undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "Preview rows" }));
    expect(await screen.findByText(/1 valid and 0 invalid rows/)).toBeTruthy();
    expect(calls.some((call) => call.path.endsWith("/enqueue"))).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: "Save draft for review" }),
    );
    expect(await screen.findByText("Row 1 · test-reel")).toBeTruthy();
    expect(
      calls.some((call) => call.path === `/batches/${batch.id}/enqueue`),
    ).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: "Queue selected reels" }),
    );
    await waitFor(() =>
      expect(
        calls.some((call) => call.path === `/batches/${batch.id}/enqueue`),
      ).toBe(true),
    );
    expect(await screen.findByText("test-reel: queued")).toBeTruthy();
  });
});
