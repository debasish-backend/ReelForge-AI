import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AppModule } from "../src/app.module";
import { ApiExceptionFilter } from "../src/api-exception.filter";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(__dirname, "../../..");
const apiRoot = resolve(repositoryRoot, "apps/api");
const tempRoot = resolve(
  repositoryRoot,
  "storage/temp",
  `phase03-${randomUUID()}`,
);
const storageRoot = resolve(tempRoot, "storage");
const originalEnvironment = {
  DATABASE_URL: process.env.DATABASE_URL,
  STORAGE_ROOT: process.env.STORAGE_ROOT,
};
let application: INestApplication;
let baseUrl: string;

jest.setTimeout(180_000);

async function openApplication(): Promise<void> {
  const module = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  application = module.createNestApplication();
  application.useGlobalFilters(new ApiExceptionFilter());
  application.setGlobalPrefix("api/v1");
  await application.init();
  await application.listen(0, "127.0.0.1");
  const address = application.getHttpServer().address() as { port: number };
  baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
}

async function jsonRequest(
  path: string,
  method = "GET",
  body?: unknown,
  headers?: Record<string, string>,
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = (await response.json()) as Record<string, unknown>;
  return { response, value };
}

async function upload(
  kind: string,
  fileName: string,
  bytes: Buffer,
  attribution?: { license?: string; source?: string },
) {
  const query = new URLSearchParams({ kind, name: fileName });
  if (attribution?.license) query.set("license", attribution.license);
  if (attribution?.source) query.set("source", attribution.source);
  const response = await fetch(`${baseUrl}/assets/import?${query.toString()}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: new Uint8Array(bytes),
  });
  return {
    response,
    value: (await response.json()) as Record<string, unknown>,
  };
}

beforeAll(async () => {
  await mkdir(resolve(storageRoot, "database"), { recursive: true });
  await mkdir(resolve(storageRoot, "assets"), { recursive: true });
  await mkdir(resolve(storageRoot, "fonts"), { recursive: true });
  await mkdir(resolve(storageRoot, "temp"), { recursive: true });
  await mkdir(resolve(tempRoot, "database"), { recursive: true });
  const databasePath = resolve(tempRoot, "database", "reelforge.db");
  await writeFile(databasePath, new Uint8Array());
  const relativeDatabase = `file:../../../storage/temp/${tempRoot.split(/[\\/]/).pop()}/database/reelforge.db`;
  process.env.DATABASE_URL = relativeDatabase;
  process.env.STORAGE_ROOT = storageRoot;
  const prismaCli = resolve(apiRoot, "node_modules/prisma/build/index.js");
  await execFileAsync(
    process.execPath,
    [
      prismaCli,
      "migrate",
      "deploy",
      "--schema",
      resolve(apiRoot, "prisma/schema.prisma"),
    ],
    {
      cwd: repositoryRoot,
      env: process.env,
      windowsHide: true,
      timeout: 60_000,
    },
  );
  await openApplication();
});

afterAll(async () => {
  await application?.close();
  if (originalEnvironment.DATABASE_URL === undefined)
    delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalEnvironment.DATABASE_URL;
  if (originalEnvironment.STORAGE_ROOT === undefined)
    delete process.env.STORAGE_ROOT;
  else process.env.STORAGE_ROOT = originalEnvironment.STORAGE_ROOT;
  await rm(tempRoot, { recursive: true, force: true });
});

describe("projects and local media library integration", () => {
  it("imports probed media, serves ranges, snapshots project assets and reopens SQLite state", async () => {
    const fixtureDir = resolve(tempRoot, "fixtures");
    await mkdir(fixtureDir, { recursive: true });
    const videoPath = resolve(fixtureDir, "synthetic video.mp4");
    const imagePath = resolve(fixtureDir, "synthetic-image.png");
    const audioPath = resolve(fixtureDir, "synthetic-audio.wav");
    await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x284:rate=24:duration=2",
        "-c:v",
        "libx264",
        "-threads",
        "1",
        "-pix_fmt",
        "yuv420p",
        "-y",
        videoPath,
      ],
      { windowsHide: true, timeout: 30_000 },
    );
    await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x160:rate=1:duration=1",
        "-frames:v",
        "1",
        "-y",
        imagePath,
      ],
      { windowsHide: true, timeout: 30_000 },
    );
    await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-y",
        audioPath,
      ],
      { windowsHide: true, timeout: 30_000 },
    );
    const videoBytes = await readFile(videoPath);
    const imageBytes = await readFile(imagePath);
    const audioBytes = await readFile(audioPath);
    const fontPath = resolve(
      repositoryRoot,
      "storage/fonts/NotoSans-ReelForge.ttf",
    );
    if (!existsSync(fontPath)) {
      await execFileAsync(
        "uv",
        [
          "run",
          "--directory",
          "services/media-engine",
          "python",
          "-m",
          "reelforge_worker.font_setup",
        ],
        {
          cwd: repositoryRoot,
          env: process.env,
          windowsHide: true,
          timeout: 60_000,
        },
      );
    }
    const fontBytes = await readFile(fontPath);

    const created = await jsonRequest("/projects", "POST", {
      name: "Kitchen story",
    });
    expect(created.response.status).toBe(201);
    const project = created.value;
    const projectId = String(project.id);
    expect((project.latestVersion as Record<string, unknown>).version).toBe(1);

    const videoUpload = await upload("video", "नमूना-video.mp4", videoBytes, {
      license: "Synthetic CC0 fixture",
      source: "Generated with FFmpeg testsrc2",
    });
    expect(videoUpload.response.status).toBe(201);
    expect((videoUpload.value.asset as Record<string, unknown>).kind).toBe(
      "video",
    );
    expect((videoUpload.value.asset as Record<string, unknown>).license).toBe(
      "Synthetic CC0 fixture",
    );
    expect((videoUpload.value.asset as Record<string, unknown>).source).toBe(
      "Generated with FFmpeg testsrc2",
    );
    const video = videoUpload.value.asset as Record<string, unknown>;
    const videoId = String(video.id);
    expect(
      (video.metadata as Record<string, unknown>).durationSeconds,
    ).toBeCloseTo(2, 1);
    const updatedAsset = await jsonRequest(`/assets/${videoId}`, "PATCH", {
      displayName: "Kitchen video",
      license: "CC0",
    });
    expect(updatedAsset.response.status).toBe(200);
    expect(updatedAsset.value.displayName).toBe("Kitchen video");
    expect(updatedAsset.value.license).toBe("CC0");
    expect(video.thumbnailUrl).toBe(`/api/v1/assets/${videoId}/thumbnail`);

    const duplicate = await upload("video", "duplicate.mp4", videoBytes);
    expect(duplicate.response.status).toBe(201);
    expect(duplicate.value.deduplicated).toBe(true);
    expect((duplicate.value.asset as Record<string, unknown>).id).toBe(videoId);

    const imageUpload = await upload("image", "cover.png", imageBytes);
    const audioUpload = await upload("audio", "voice.wav", audioBytes, {
      license: "CC0",
    });
    expect(imageUpload.response.status).toBe(201);
    expect(audioUpload.response.status).toBe(201);
    const image = imageUpload.value.asset as Record<string, unknown>;
    const audio = audioUpload.value.asset as Record<string, unknown>;
    const fontUpload = await upload(
      "font",
      "NotoSans-ReelForge.ttf",
      fontBytes,
      { license: "OFL-1.1" },
    );
    expect(fontUpload.response.status).toBe(201);
    expect((fontUpload.value.asset as Record<string, unknown>).kind).toBe(
      "font",
    );
    const invalidFont = await upload("font", "broken.ttf", Buffer.from("nope"));
    expect(invalidFont.response.status).toBe(415);
    expect(invalidFont.value.code).toBe("FONT_PROBE_FAILED");

    const page = await jsonRequest("/assets?page=1&pageSize=2");
    expect(page.response.status).toBe(200);
    expect((page.value.items as unknown[]).length).toBe(2);
    expect(page.value.total).toBe(4);
    const thumbnailUrl = String(video.thumbnailUrl).replace("/api/v1", "");
    const thumbnail = await fetch(`${baseUrl}${thumbnailUrl}`);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get("content-type")).toContain("image/jpeg");

    const range = await fetch(`${baseUrl}/assets/${videoId}/content`, {
      headers: { Range: "bytes=0-127" },
    });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toMatch(/^bytes 0-127\//);
    expect((await range.arrayBuffer()).byteLength).toBe(128);

    const traversal = await upload("video", "..\\..\\outside.mp4", videoBytes);
    expect(traversal.response.status).toBe(400);
    const invalid = await upload(
      "video",
      "fake.mp4",
      Buffer.from("not an mp4"),
    );
    expect(invalid.response.status).toBe(415);
    expect((invalid.value as Record<string, unknown>).code).toBe(
      "MEDIA_PROBE_FAILED",
    );

    const snapshotManifest = {
      schemaVersion: 1,
      projectId,
      composition: { width: 360, height: 640, fps: 30, durationFrames: 450 },
      tracks: [
        {
          id: randomUUID(),
          type: "video",
          zIndex: 0,
          startFrame: 0,
          durationFrames: 450,
          assetId: videoId,
          sourceStartFrame: 0,
          fit: "cover",
          transform: { x: 0, y: 0, scale: 1, rotation: 0 },
          effects: [],
        },
      ],
      export: {
        format: "mp4",
        videoCodec: "libx264",
        pixelFormat: "yuv420p",
        faststart: true,
      },
    };
    const version = await jsonRequest(
      `/projects/${projectId}/versions`,
      "POST",
      { manifest: snapshotManifest },
    );
    expect(version.response.status).toBe(201);
    expect((version.value as Record<string, unknown>).version).toBe(2);
    const staleVersion = await jsonRequest(
      `/projects/${projectId}/versions`,
      "POST",
      { manifest: snapshotManifest, expectedLatestVersion: 1 },
    );
    expect(staleVersion.response.status).toBe(409);
    expect(staleVersion.value.code).toBe("PROJECT_VERSION_CONFLICT");
    const queuedRender = await jsonRequest("/render-jobs", "POST", {
      projectVersionId: (version.value as Record<string, unknown>).id,
      profile: "preview",
    });
    expect(queuedRender.response.status).toBe(201);
    const renderReferenceDelete = await jsonRequest(
      `/assets/${videoId}`,
      "DELETE",
    );
    expect(renderReferenceDelete.response.status).toBe(409);
    expect(
      (renderReferenceDelete.value.details as Record<string, unknown>)
        .renderJobReferences,
    ).toBe(1);
    const queuedRenderCancel = await jsonRequest(
      `/render-jobs/${String(queuedRender.value.id)}/cancel`,
      "POST",
    );
    expect(queuedRenderCancel.value.status).toBe("CANCELLED");
    const invalidVersion = await jsonRequest(
      `/projects/${projectId}/versions`,
      "POST",
      {
        manifest: { schemaVersion: 1 },
      },
    );
    expect(invalidVersion.response.status).toBe(400);
    const blockedDelete = await jsonRequest(`/assets/${videoId}`, "DELETE");
    expect(blockedDelete.response.status).toBe(409);
    expect((blockedDelete.value as Record<string, unknown>).code).toBe(
      "ASSET_IN_USE",
    );

    const renamed = await jsonRequest(`/projects/${projectId}`, "PATCH", {
      name: "Kitchen story v2",
    });
    expect(renamed.response.status).toBe(200);
    expect(renamed.value.name).toBe("Kitchen story v2");
    const versions = await jsonRequest(
      `/projects/${projectId}/versions?page=1&pageSize=10`,
    );
    expect((versions.value.items as unknown[]).length).toBe(2);

    await application.close();
    await openApplication();
    const reopened = await jsonRequest(`/projects/${projectId}`);
    expect(reopened.response.status).toBe(200);
    expect(reopened.value.name).toBe("Kitchen story v2");
    expect(
      (reopened.value.latestVersion as Record<string, unknown>).version,
    ).toBe(2);
    const reopenedRange = await fetch(`${baseUrl}/assets/${videoId}/content`, {
      headers: { Range: "bytes=128-255" },
    });
    expect(reopenedRange.status).toBe(206);
    expect((await reopenedRange.arrayBuffer()).byteLength).toBe(128);

    const unusedDelete = await jsonRequest(
      `/assets/${String(audio.id)}`,
      "DELETE",
    );
    expect(unusedDelete.response.status).toBe(200);
    const projectDelete = await jsonRequest(`/projects/${projectId}`, "DELETE");
    expect(projectDelete.response.status).toBe(200);
    const nowUnusedDelete = await jsonRequest(`/assets/${videoId}`, "DELETE");
    expect(nowUnusedDelete.response.status).toBe(200);
    expect(image.id).toBeTruthy();
  });
});
