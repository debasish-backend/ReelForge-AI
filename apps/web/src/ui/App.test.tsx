import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditorManifest } from "./editor-model";
import { App } from "./App";

const { socketOn, socketDisconnect } = vi.hoisted(() => ({
  socketOn: vi.fn(),
  socketDisconnect: vi.fn(),
}));
vi.mock("socket.io-client", () => ({
  io: () => ({ on: socketOn, disconnect: socketDisconnect }),
}));

const projectId = "018f7f5a-3b2c-7abc-8def-0123456789ab";
const assetId = "018f7f5a-3b2c-7abc-8def-1123456789ab";
const emptyManifest = {
  schemaVersion: 1 as const,
  projectId,
  composition: { width: 360, height: 640, fps: 30, durationFrames: 450 },
  tracks: [],
  export: {
    format: "mp4" as const,
    videoCodec: "libx264" as const,
    pixelFormat: "yuv420p" as const,
    faststart: true as const,
  },
};
const project = {
  id: projectId,
  name: "Kitchen story",
  createdAt: "2026-11-26T10:00:00.000Z",
  updatedAt: "2026-11-26T10:00:00.000Z",
  latestVersion: {
    id: "version-1",
    projectId,
    version: 1,
    manifest: emptyManifest,
    createdAt: "2026-11-26T10:00:00.000Z",
  },
};
const asset = {
  id: assetId,
  originalName: "sample.mp4",
  displayName: "sample.mp4",
  kind: "video" as const,
  mimeType: "video/mp4",
  sizeBytes: 1024,
  checksum: "d".repeat(64),
  metadata: { durationSeconds: 2, streams: [{ width: 160, height: 284 }] },
  license: "Synthetic CC0",
  source: "Generated test video",
  thumbnailUrl: `/api/v1/assets/${assetId}/thumbnail`,
  contentUrl: `/api/v1/assets/${assetId}/content`,
  createdAt: "2026-11-26T10:00:00.000Z",
};

function renderApp() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>,
  );
}

describe("ReelForge library and projects", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.pushState({}, "", "/");
    socketOn.mockReset();
    socketDisconnect.mockReset();
  });

  it("shows an empty local-first project library", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => ({
        ok: true,
        json: async () =>
          String(input).match(/\/(templates|brand-profiles)$/)
            ? []
            : {
                status: "ok",
                service: "api",
                items: [],
                total: 0,
                page: 1,
                pageSize: 24,
              },
      })),
    );
    renderApp();

    expect(screen.getByText("LOCAL STUDIO")).toBeTruthy();
    expect(screen.getByText("Recent projects")).toBeTruthy();
    expect(
      await screen.findByText("Your next story starts here."),
    ).toBeTruthy();
    expect(screen.getByText("Media library")).toBeTruthy();
  });

  it("opens the Batch studio from the main navigation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        const result = url.pathname.endsWith("/health")
          ? { status: "ok", service: "api" }
          : url.pathname.endsWith("/batches") ||
              url.pathname.endsWith("/projects") ||
              url.pathname.endsWith("/assets")
            ? url.pathname.endsWith("/batches")
              ? []
              : { items: [], total: 0, page: 1, pageSize: 24 }
            : [];
        return { ok: true, json: async () => result };
      }),
    );
    renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Batch studio" }));
    expect(await screen.findByText("Build reels in batches")).toBeTruthy();
    expect(screen.getByText("Saved batches")).toBeTruthy();
  });

  it("opens the weekly planner and saves a manual platform draft without posting", async () => {
    const calls: Array<{ path: string; method: string; body?: string }> = [];
    const entry = {
      id: "018f7f5a-3b2c-7abc-8def-0123456789ab",
      title: "Monday reflection",
      platform: "instagram",
      status: "DRAFT",
      scheduledAt: "2026-11-23T12:00:00.000Z",
      caption: "One useful pause.",
      hashtags: ["#focus"],
      renderJobId: null,
      coverAssetId: null,
      render: null,
      cover: null,
      publishedUrl: null,
      publishedAt: null,
      analytics: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        calls.push({
          path: url.pathname.replace("/api/v1", ""),
          method,
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        let result: unknown = [];
        if (url.pathname.endsWith("/health")) result = { status: "ok" };
        else if (url.pathname.endsWith("/planner/calendar") && method === "GET")
          result = {
            items: calls.some(
              (call) =>
                call.method === "POST" && call.path === "/planner/calendar",
            )
              ? [entry]
              : [],
          };
        else if (
          url.pathname.endsWith("/planner/calendar") &&
          method === "POST"
        )
          result = entry;
        else if (url.pathname.endsWith("/planner/exports")) result = [];
        else if (url.pathname.endsWith("/planner/analytics")) {
          const metric = {
            value: null,
            knownEntries: 0,
            totalEntries: 0,
            complete: false,
          };
          result = {
            publishedEntries: 0,
            metrics: {
              reach: metric,
              watchTimeSeconds: metric,
              saves: metric,
              shares: metric,
              followersGained: metric,
            },
            followerConversionRatePercent: {
              value: null,
              eligibleEntries: 0,
              totalEntries: 0,
            },
          };
        } else if (url.pathname.endsWith("/assets")) result = { items: [] };
        return { ok: true, status: 200, json: async () => result };
      }),
    );
    renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Content planner" }));
    expect(await screen.findByText("Weekly calendar")).toBeTruthy();
    expect(
      screen.getByText(
        "Manual publishing only. ReelForge does not post to social platforms.",
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Post title"), {
      target: { value: "Monday reflection" },
    });
    fireEvent.change(screen.getByLabelText("Platform caption"), {
      target: { value: "One useful pause." },
    });
    fireEvent.change(screen.getByPlaceholderText("#reels #story"), {
      target: { value: "#focus" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.path === "/planner/calendar" && call.method === "POST",
        ),
      ).toBe(true),
    );
    const createRequest = JSON.parse(
      calls.find(
        (call) => call.path === "/planner/calendar" && call.method === "POST",
      )!.body!,
    );
    expect(createRequest).toMatchObject({
      title: "Monday reflection",
      platform: "instagram",
      caption: "One useful pause.",
      hashtags: ["#focus"],
    });
    expect(createRequest).not.toHaveProperty("status");
    expect(
      calls.some(
        (call) => call.method === "POST" && call.path.includes("publish"),
      ),
    ).toBe(false);
  });

  it("shows encoder and storage diagnostics and runs only the requested cleanup", async () => {
    const calls: Array<{ path: string; method: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        calls.push({ path: url.pathname, method });
        const body = url.pathname.endsWith("/health")
          ? { status: "ok", service: "api" }
          : url.pathname.endsWith("/diagnostics/cleanup")
            ? { removedEntries: 2, removedProxyFiles: 1 }
            : {
                appVersion: "0.1.0",
                nodeVersion: "v24.11.0",
                platform: "win32",
                storage: { totalBytes: 10_000_000, freeBytes: 5_000_000 },
                database: { connected: true, fileBytes: 1000 },
                queue: { completed: 2 },
                assetCount: 3,
                proxyCache: { fileCount: 1, bytes: 2000 },
                worker: {
                  available: true,
                  textShapingReady: true,
                  ffmpeg: {
                    version: "FFmpeg smoke fixture",
                    selected: "h264_nvenc",
                    fallbackReason: null,
                    encoders: {
                      h264_nvenc: { listed: true, smokeTest: true },
                      h264_qsv: { listed: true, smokeTest: true },
                      libx264: { listed: true, smokeTest: true },
                    },
                    ffprobeAvailable: true,
                  },
                },
              };
        return { ok: true, status: 200, json: async () => body };
      }),
    );
    renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Diagnostics" }));
    expect(
      await screen.findByRole("heading", { name: "Diagnostics" }),
    ).toBeTruthy();
    expect(await screen.findByText("h264_nvenc")).toBeTruthy();
    expect(screen.getByText("NVIDIA NVENC: ready")).toBeTruthy();
    expect(screen.getByText("CPU libx264: ready")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Run safe cleanup" }));
    expect(
      await screen.findByText(
        "Cleanup removed 2 stale render files and 1 unused proxies.",
      ),
    ).toBeTruthy();
    expect(
      calls.some(
        (call) =>
          call.path.endsWith("/diagnostics/cleanup") && call.method === "POST",
      ),
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Restore backup",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("creates a project and exposes a seekable video preview in the project screen", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        calls.push({
          url: url.toString(),
          method,
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        let body: unknown = {};
        if (url.pathname.endsWith("/health"))
          body = { status: "ok", service: "api" };
        else if (
          url.pathname.endsWith("/templates") ||
          url.pathname.endsWith("/brand-profiles")
        )
          body = [];
        else if (url.pathname.endsWith("/projects") && method === "GET")
          body = { items: [], total: 0, page: 1, pageSize: 24 };
        else if (url.pathname.endsWith("/assets"))
          body = { items: [asset], total: 1, page: 1, pageSize: 12 };
        else if (url.pathname.endsWith("/projects") && method === "POST")
          body = project;
        else if (url.pathname === `/api/v1/projects/${projectId}`)
          body = project;
        else if (
          url.pathname === `/api/v1/projects/${projectId}/versions` &&
          method === "GET"
        )
          body = {
            items: [project.latestVersion],
            total: 1,
            page: 1,
            pageSize: 8,
          };
        else if (
          url.pathname === `/api/v1/projects/${projectId}/versions` &&
          method === "POST"
        ) {
          const sent = JSON.parse(String(init?.body)) as {
            manifest: typeof emptyManifest;
          };
          body = {
            id: "version-2",
            projectId,
            version: 2,
            manifest: sent.manifest,
            createdAt: "2026-11-26T10:01:00.000Z",
          };
        } else if (url.pathname === "/api/v1/render-jobs" && method === "POST")
          body = {
            id: "018f7f5a-3b2c-7abc-8def-555555555555",
            projectName: "Kitchen story",
            versionNumber: 1,
            profile: "preview",
            status: "QUEUED",
            progress: 0,
            sequence: 0,
            attemptCount: 0,
            cancelRequested: false,
            createdAt: "2026-11-26T10:02:00.000Z",
            attempts: [],
            export: null,
          };
        else if (url.pathname === "/api/v1/render-jobs")
          body = { items: [], total: 0, page: 1, pageSize: 50 };
        return { ok: true, status: 200, json: async () => body };
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    renderApp();

    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    const nameInput = await screen.findByLabelText("Project name");
    fireEvent.change(nameInput, { target: { value: "Kitchen story" } });
    fireEvent.submit(nameInput.closest("form")!);

    expect(
      await screen.findByRole("heading", { name: "Kitchen story" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Add sample.mp4 to timeline" }),
    );
    const video = (await screen.findByLabelText(
      "Preview sample.mp4",
    )) as HTMLVideoElement;
    expect(video.preload).toBe("metadata");
    expect(video.src).toBe(
      `http://127.0.0.1:3000/api/v1/assets/${assetId}/content`,
    );
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" &&
            call.url.endsWith(`/projects/${projectId}/versions`),
        ),
      ).toBe(true),
    );
    const savedVersion = calls.find(
      (call) =>
        call.method === "POST" &&
        call.url.endsWith(`/projects/${projectId}/versions`),
    );
    expect(
      JSON.parse(savedVersion?.body ?? "{}").manifest.tracks[0].assetId,
    ).toBe(assetId);
    await screen.findByText("Saved · Version 2");
    fireEvent.click(screen.getByRole("button", { name: "Preview render" }));
    expect(
      await screen.findByRole("heading", { name: "Render queue" }),
    ).toBeTruthy();
    const queuedCall = calls.find(
      (call) =>
        call.method === "POST" &&
        new URL(call.url).pathname === "/api/v1/render-jobs",
    );
    expect(JSON.parse(queuedCall?.body ?? "{}")).toMatchObject({
      projectVersionId: "version-2",
      profile: "preview",
    });
  });

  it("edits a reel in the timeline, previews it, autosaves, and queues the saved version", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    window.history.pushState({}, "", `/projects/${projectId}`);
    let latestVersion = project.latestVersion;
    const savedManifests: Array<typeof emptyManifest> = [];
    const queueBodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        let body: unknown = {};
        if (url.pathname.endsWith("/health"))
          body = { status: "ok", service: "api" };
        else if (url.pathname === `/api/v1/projects/${projectId}`)
          body = { ...project, latestVersion };
        else if (url.pathname === "/api/v1/assets")
          body = { items: [asset], total: 1, page: 1, pageSize: 100 };
        else if (
          url.pathname === `/api/v1/projects/${projectId}/versions` &&
          method === "GET"
        )
          body = {
            items: [latestVersion],
            total: latestVersion.version,
            page: 1,
            pageSize: 50,
          };
        else if (
          url.pathname === `/api/v1/projects/${projectId}/versions` &&
          method === "POST"
        ) {
          const sent = JSON.parse(String(init?.body)) as {
            manifest: typeof emptyManifest;
            expectedLatestVersion: number;
          };
          savedManifests.push(sent.manifest);
          latestVersion = {
            id: `version-${latestVersion.version + 1}`,
            projectId,
            version: latestVersion.version + 1,
            manifest: sent.manifest,
            createdAt: new Date().toISOString(),
          };
          body = latestVersion;
        } else if (
          url.pathname === "/api/v1/render-jobs" &&
          method === "POST"
        ) {
          queueBodies.push(JSON.parse(String(init?.body)));
          body = {
            id: "018f7f5a-3b2c-7abc-8def-555555555555",
            projectVersionId: latestVersion.id,
            projectName: "Kitchen story",
            versionNumber: latestVersion.version,
            profile: "final",
            status: "QUEUED",
            progress: 0,
            sequence: 0,
            attemptCount: 0,
            cancelRequested: false,
            createdAt: new Date().toISOString(),
            attempts: [],
            export: null,
          };
        } else if (url.pathname === "/api/v1/render-jobs")
          body = { items: [], total: 0, page: 1, pageSize: 50 };
        return { ok: true, status: 200, json: async () => body };
      }),
    );
    renderApp();

    expect(await screen.findByRole("heading", { name: "Canvas" })).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Add sample.mp4 to timeline" }),
    );
    expect(await screen.findByLabelText("Preview sample.mp4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add text layer/ }));
    const textInput = screen.getByRole("textbox", { name: "Text content" });
    fireEvent.change(textInput, { target: { value: "नमस्ते, reel" } });
    expect((textInput as HTMLTextAreaElement).value).toBe("नमस्ते, reel");

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: "Text content",
          }) as HTMLTextAreaElement
        ).value,
      ).not.toBe("नमस्ते, reel"),
    );
    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: "Text content",
          }) as HTMLTextAreaElement
        ).value,
      ).toBe("नमस्ते, reel"),
    );

    fireEvent.change(screen.getByRole("slider", { name: "Playhead" }), {
      target: { value: "30" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Split/ }));
    expect(screen.getByText("3 layers")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();

    await waitFor(() => expect(savedManifests.length).toBeGreaterThan(0), {
      timeout: 4000,
    });
    await screen.findByText(/Saved · Version/);
    fireEvent.click(screen.getByRole("button", { name: /Export video/ }));
    expect(
      await screen.findByRole("heading", { name: "Render queue" }),
    ).toBeTruthy();
    expect(queueBodies[0]).toMatchObject({
      projectVersionId: latestVersion.id,
      profile: "final",
    });
    expect(
      (
        latestVersion.manifest.tracks as Array<{
          type: string;
          content?: string;
        }>
      ).some(
        (track) => track.type === "text" && track.content === "नमस्ते, reel",
      ),
    ).toBe(true);
  });

  it("adds mixed audio clips, script captions, SRT timing and reports missing Piper voices", async () => {
    window.history.pushState({}, "", `/projects/${projectId}`);
    const music = {
      ...asset,
      id: "018f7f5a-3b2c-7abc-8def-2123456789ab",
      originalName: "music.wav",
      displayName: "music.wav",
      kind: "audio" as const,
      mimeType: "audio/wav",
      thumbnailUrl: `/api/v1/assets/${assetId}/thumbnail`,
      contentUrl: `/api/v1/assets/${assetId}/content`,
      metadata: { durationSeconds: 8 },
    };
    const saved: EditorManifest[] = [];
    let latestVersion: Omit<
      NonNullable<typeof project.latestVersion>,
      "manifest"
    > & {
      manifest: EditorManifest;
    } = {
      ...project.latestVersion!,
      manifest: emptyManifest as EditorManifest,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        if (url.pathname === "/api/v1/audio-studio/voices")
          return {
            ok: true,
            json: async () => ({
              available: false,
              voices: [],
              message:
                "Piper is not installed. Install Piper and add a licensed voice model.",
            }),
          };
        if (url.pathname.endsWith("/health"))
          return {
            ok: true,
            json: async () => ({ status: "ok", service: "api" }),
          };
        if (url.pathname === `/api/v1/projects/${projectId}`)
          return {
            ok: true,
            json: async () => ({ ...project, latestVersion }),
          };
        if (url.pathname === "/api/v1/assets")
          return {
            ok: true,
            json: async () => ({
              items: [music],
              total: 1,
              page: 1,
              pageSize: 100,
            }),
          };
        if (
          url.pathname === `/api/v1/projects/${projectId}/versions` &&
          method === "GET"
        )
          return {
            ok: true,
            json: async () => ({
              items: [latestVersion],
              total: 1,
              page: 1,
              pageSize: 50,
            }),
          };
        if (
          url.pathname === `/api/v1/projects/${projectId}/versions` &&
          method === "POST"
        ) {
          const body = JSON.parse(String(init?.body)) as {
            manifest: EditorManifest;
          };
          saved.push(body.manifest);
          latestVersion = {
            ...latestVersion,
            id: `version-${saved.length + 1}`,
            version: saved.length + 1,
            manifest: body.manifest,
          };
          return { ok: true, json: async () => latestVersion };
        }
        if (url.pathname === "/api/v1/render-jobs")
          return {
            ok: true,
            json: async () => ({ items: [], total: 0, page: 1, pageSize: 50 }),
          };
        return { ok: true, json: async () => ({}) };
      }),
    );
    renderApp();

    expect(await screen.findByRole("heading", { name: "Canvas" })).toBeTruthy();
    expect(
      await screen.findByText(
        "Piper is not installed. Install Piper and add a licensed voice model.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Add music.wav to timeline" }),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Audio role" }), {
      target: { value: "narration" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Loop audio clip" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Add music.wav to timeline" }),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Audio role" }), {
      target: { value: "music" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Duck music under narration" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Caption script" }), {
      target: { value: "A first caption\nA second caption" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add timed captions" }));
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), {
      timeout: 5000,
    });
    const manifest = saved.at(-1)!;
    expect(
      manifest.tracks.filter((track) => track.type === "audio"),
    ).toHaveLength(2);
    expect(manifest.tracks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "audio",
          role: "narration",
          loop: true,
        }),
        expect.objectContaining({
          type: "audio",
          role: "music",
          ducking: true,
        }),
        expect.objectContaining({
          type: "text",
          caption: true,
          content: "A first caption",
        }),
      ]),
    );
    expect(screen.getByRole("button", { name: "Download SRT" })).toBeTruthy();
  });

  it("shows persisted queue progress, retries failures, and links verified exports", async () => {
    window.history.pushState({}, "", "/renders");
    const completed = {
      id: "018f7f5a-3b2c-7abc-8def-222222222222",
      projectVersionId: "version-1",
      projectName: "Finished story",
      versionNumber: 2,
      profile: "preview",
      status: "COMPLETED",
      progress: 1,
      sequence: 8,
      attemptCount: 1,
      cancelRequested: false,
      createdAt: "2026-11-26T10:00:00.000Z",
      startedAt: "2026-11-26T10:00:01.000Z",
      completedAt: "2026-11-26T10:00:04.000Z",
      error: null,
      attempts: [],
      export: {
        id: "018f7f5a-3b2c-7abc-8def-333333333333",
        checksum: "e".repeat(64),
        sizeBytes: 2048,
        createdAt: "2026-11-26T10:00:04.000Z",
        downloadUrl:
          "/api/v1/render-jobs/018f7f5a-3b2c-7abc-8def-222222222222/export",
        metadata: { width: 360, height: 640, fps: 30, durationSeconds: 15 },
      },
    };
    let failed: Record<string, unknown> = {
      id: "018f7f5a-3b2c-7abc-8def-444444444444",
      projectVersionId: "version-1",
      projectName: "Retry story",
      versionNumber: 1,
      profile: "final",
      status: "FAILED",
      progress: 0.35,
      sequence: 4,
      attemptCount: 1,
      cancelRequested: false,
      createdAt: "2026-11-26T10:00:00.000Z",
      startedAt: "2026-11-26T10:00:01.000Z",
      completedAt: "2026-11-26T10:00:03.000Z",
      error: { code: "FONT_MISSING", message: "Font asset is unavailable" },
      attempts: [],
      export: null,
    };
    const calls: Array<{ path: string; method: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        calls.push({ path: url.pathname, method });
        if (url.pathname.endsWith("/health"))
          return {
            ok: true,
            json: async () => ({ status: "ok", service: "api" }),
          };
        if (url.pathname === "/api/v1/render-jobs" && method === "GET")
          return {
            ok: true,
            json: async () => ({
              items: [completed, failed],
              total: 2,
              page: 1,
              pageSize: 50,
            }),
          };
        if (url.pathname.endsWith("/retry") && method === "POST") {
          failed = { ...failed, status: "QUEUED", progress: 0, error: null };
          return { ok: true, json: async () => failed };
        }
        return { ok: true, json: async () => ({}) };
      }),
    );
    renderApp();

    expect(
      await screen.findByRole("heading", { name: "Render queue" }),
    ).toBeTruthy();
    expect(await screen.findByText("Finished story")).toBeTruthy();
    const download = screen.getByRole("link", { name: /Download MP4/ });
    expect(download.getAttribute("href")).toBe(
      "http://127.0.0.1:3000/api/v1/render-jobs/018f7f5a-3b2c-7abc-8def-222222222222/export",
    );
    expect(
      (screen.getByLabelText("Progress Finished story") as HTMLProgressElement)
        .value,
    ).toBe(1);

    fireEvent.click(
      await screen.findByRole("button", { name: "Retry render" }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.method === "POST" && call.path.endsWith("/retry"),
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.getByText("QUEUED")).toBeTruthy());
    expect(socketOn).toHaveBeenCalledWith(
      "render.progress",
      expect.any(Function),
    );
    expect(socketOn).toHaveBeenCalledWith(
      "render.status",
      expect.any(Function),
    );
  });
});
