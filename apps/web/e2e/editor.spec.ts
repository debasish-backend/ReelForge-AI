import { expect, test } from "@playwright/test";
import { textAnchor } from "../src/ui/editor-model";
import type { EditorTrack } from "../src/ui/editor-model";

const projectId = "018f7f5a-3b2c-7abc-8def-0123456789ab";
const assetId = "018f7f5a-3b2c-7abc-8def-1123456789ab";
const manifest = () => ({
  schemaVersion: 1,
  projectId,
  composition: { width: 360, height: 640, fps: 30, durationFrames: 450 },
  tracks: [] as Array<Record<string, unknown>>,
  export: {
    format: "mp4",
    videoCodec: "libx264",
    pixelFormat: "yuv420p",
    faststart: true,
  },
});

test("edit, undo/redo, autosave, reopen, preview and queue an export", async ({
  page,
}) => {
  await page.routeWebSocket("ws://127.0.0.1:3000/socket.io/**", (socket) => {
    socket.close();
  });
  let latest = {
    id: "version-1",
    projectId,
    version: 1,
    manifest: manifest(),
    createdAt: "2026-11-26T10:00:00.000Z",
  };
  const queued: Array<Record<string, unknown>> = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith("/health"))
      return route.fulfill({ json: { status: "ok", service: "api" } });
    if (url.pathname === `/api/v1/projects/${projectId}`)
      return route.fulfill({
        json: {
          id: projectId,
          name: "Browser story",
          createdAt: latest.createdAt,
          updatedAt: latest.createdAt,
          latestVersion: latest,
        },
      });
    if (url.pathname === "/api/v1/assets")
      return route.fulfill({
        json: {
          items: [
            {
              id: assetId,
              displayName: "Local clip.mp4",
              originalName: "Local clip.mp4",
              kind: "video",
              mimeType: "video/mp4",
              sizeBytes: 1000,
              checksum: "a".repeat(64),
              metadata: { durationSeconds: 2 },
              license: "Synthetic",
              source: "Generated fixture",
              thumbnailUrl: null,
              contentUrl: `/api/v1/assets/${assetId}/content`,
              createdAt: latest.createdAt,
            },
          ],
          total: 1,
          page: 1,
          pageSize: 100,
        },
      });
    if (
      url.pathname === `/api/v1/projects/${projectId}/versions` &&
      request.method() === "GET"
    )
      return route.fulfill({
        json: { items: [latest], total: latest.version, page: 1, pageSize: 50 },
      });
    if (
      url.pathname === `/api/v1/projects/${projectId}/versions` &&
      request.method() === "POST"
    ) {
      const body = request.postDataJSON() as {
        manifest: ReturnType<typeof manifest>;
        expectedLatestVersion: number;
      };
      if (body.expectedLatestVersion !== latest.version)
        return route.fulfill({
          status: 409,
          json: {
            code: "PROJECT_VERSION_CONFLICT",
            message: "A newer version exists",
          },
        });
      latest = {
        id: `version-${latest.version + 1}`,
        projectId,
        version: latest.version + 1,
        manifest: body.manifest,
        createdAt: new Date().toISOString(),
      };
      return route.fulfill({ json: latest });
    }
    if (url.pathname === "/api/v1/render-jobs" && request.method() === "POST") {
      queued.push(request.postDataJSON() as Record<string, unknown>);
      return route.fulfill({
        json: {
          id: "018f7f5a-3b2c-7abc-8def-555555555555",
          projectVersionId: latest.id,
          projectName: "Browser story",
          versionNumber: latest.version,
          profile: "final",
          status: "QUEUED",
          progress: 0,
          sequence: 0,
          attemptCount: 0,
          cancelRequested: false,
          createdAt: new Date().toISOString(),
          attempts: [],
          export: null,
        },
      });
    }
    if (url.pathname === "/api/v1/render-jobs")
      return route.fulfill({
        json: { items: [], total: 0, page: 1, pageSize: 50 },
      });
    return route.fulfill({
      status: 404,
      json: {
        code: "TEST_ROUTE_MISSING",
        message: `No browser fixture for ${url.pathname}`,
      },
    });
  });

  await page.goto(`/projects/${projectId}`);
  await expect(page.getByRole("heading", { name: "Canvas" })).toBeVisible();
  await page
    .getByRole("button", { name: "Add Local clip.mp4 to timeline" })
    .click();
  await expect(page.getByLabel("Preview Local clip.mp4")).toBeVisible();
  const trimHandle = page.getByRole("button", {
    name: "Trim end Local clip.mp4",
  });
  await trimHandle.scrollIntoViewIfNeeded();
  const trimBounds = await trimHandle.boundingBox();
  expect(trimBounds).not.toBeNull();
  await page.mouse.move(
    trimBounds!.x + trimBounds!.width / 2,
    trimBounds!.y + trimBounds!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    trimBounds!.x + trimBounds!.width / 2 + 20,
    trimBounds!.y + trimBounds!.height / 2,
  );
  await page.mouse.up();
  const trimmedFrames = Number(
    await page
      .getByRole("spinbutton", { name: "Clip duration frames" })
      .inputValue(),
  );
  expect(trimmedFrames).toBeGreaterThan(60);
  await page.getByRole("button", { name: /Add text layer/ }).click();
  await page.getByRole("textbox", { name: "Text content" }).fill("नमस्ते reel");
  await page.keyboard.press("Control+z");
  await expect(
    page.getByRole("textbox", { name: "Text content" }),
  ).not.toHaveValue("नमस्ते reel");
  await page.keyboard.press("Control+y");
  await expect(page.getByRole("textbox", { name: "Text content" })).toHaveValue(
    "नमस्ते reel",
  );

  await page.getByRole("slider", { name: "Playhead" }).fill("30");
  await page.getByRole("button", { name: /Split/ }).click();
  await expect(page.getByText("3 layers")).toBeVisible();
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("slider", { name: "Playhead" }).fill("0");
  await expect(page.locator(".preview-text").first()).toBeVisible();
  await expect(page.getByText(/Saved · Version/)).toBeVisible({
    timeout: 5000,
  });

  const textTrack = latest.manifest.tracks.find(
    (track) => track.type === "text",
  )!;
  const expectedTextPosition = textAnchor(textTrack as EditorTrack, 360, 640);
  const canvasBox = await page.locator(".preview-canvas").boundingBox();
  const textBox = await page.locator(".preview-text").first().boundingBox();
  expect(canvasBox).not.toBeNull();
  expect(textBox).not.toBeNull();
  expect(
    Math.abs(
      textBox!.x + textBox!.width / 2 - (canvasBox!.x + canvasBox!.width / 2),
    ),
  ).toBeLessThan(3);
  expect(
    Math.abs(
      textBox!.y - (canvasBox!.y + canvasBox!.height * expectedTextPosition.y),
    ),
  ).toBeLessThan(5);
  expect(textTrack.startFrame).toBe(0);
  expect(
    latest.manifest.tracks.filter((track) => track.type === "text"),
  ).toHaveLength(2);
  expect(
    latest.manifest.tracks.find((track) => track.type === "text")
      ?.durationFrames,
  ).toBe(30);

  await page.getByRole("button", { name: /Export video/ }).click();
  await expect(
    page.getByRole("heading", { name: "Render queue" }),
  ).toBeVisible();
  expect(queued[0]).toMatchObject({
    projectVersionId: latest.id,
    profile: "final",
  });
  await page.goto(`/projects/${projectId}`);
  await expect(page.getByRole("heading", { name: "Canvas" })).toBeVisible();
  await expect(page.locator(".preview-text").first()).toContainText(
    "नमस्ते reel",
  );
  expect(latest.version).toBeGreaterThan(1);
});
