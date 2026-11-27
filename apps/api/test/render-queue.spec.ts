import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { Server } from "socket.io";
import { io, type Socket } from "socket.io-client";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { AppModule } from "../src/app.module";
import { ApiExceptionFilter } from "../src/api-exception.filter";
import { DatabaseService } from "../src/database.service";
import { RenderQueueService } from "../src/render-queue/render-queue.service";
import { RenderEventsService } from "../src/render-queue/render-events.service";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(__dirname, "../../..");
const apiRoot = resolve(repositoryRoot, "apps/api");
const workerRoot = resolve(repositoryRoot, "services/media-engine");
const tempRoot = resolve(
  repositoryRoot,
  "storage/temp",
  `phase04-${randomUUID()}`,
);
const storageRoot = resolve(tempRoot, "storage");
const originalEnvironment = {
  DATABASE_URL: process.env.DATABASE_URL,
  STORAGE_ROOT: process.env.STORAGE_ROOT,
  INTERNAL_API_TOKEN: process.env.INTERNAL_API_TOKEN,
  WORKER_HOST: process.env.WORKER_HOST,
  WORKER_PORT: process.env.WORKER_PORT,
};
let application: INestApplication | undefined;
let worker: ChildProcess | undefined;
let socketClient: Socket | undefined;
let baseUrl = "";
let token = "";

jest.setTimeout(240_000);

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address() as { port: number };
  await new Promise<void>((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
  return address.port;
}

async function startWorker(port: number): Promise<ChildProcess> {
  const python = resolve(workerRoot, ".venv/Scripts/python.exe");
  if (!existsSync(python))
    throw new Error("The locked media-engine uv environment is missing");
  const child = spawn(
    python,
    [
      "-m",
      "uvicorn",
      "reelforge_worker.main:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: workerRoot,
      env: {
        ...process.env,
        STORAGE_ROOT: storageRoot,
        INTERNAL_API_TOKEN: token,
      },
      windowsHide: true,
      stdio: "ignore",
    },
  );
  child.once("error", (error) => {
    throw error;
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`Worker exited with ${child.exitCode}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) return child;
    } catch {
      await delay(100);
    }
  }
  child.kill();
  throw new Error("Render worker did not become healthy in time");
}

async function openApi(): Promise<void> {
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
  const sockets = new Server(application.getHttpServer(), {
    cors: { origin: "http://127.0.0.1:5173" },
  });
  application.get(RenderEventsService).attach(sockets);
  application.get(RenderQueueService).start();
}

async function connectSocket(): Promise<Socket> {
  const socket = io(baseUrl.replace("/api/v1", ""), {
    transports: ["websocket"],
    reconnection: false,
  });
  await new Promise<void>((resolveConnect, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Socket.IO connection timed out")),
      5_000,
    );
    socket.once("connect", () => {
      clearTimeout(timeout);
      resolveConnect();
    });
    socket.once("connect_error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  return socket;
}

async function api(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { response, json };
}

async function waitForJob(
  jobId: string,
  predicate: (job: any) => boolean,
  timeoutMs = 90_000,
) {
  const deadline = Date.now() + timeoutMs;
  let latest: Record<string, any> = {};
  while (Date.now() < deadline) {
    const response = await api(`/render-jobs/${jobId}`);
    if (!response.response.ok) throw new Error(JSON.stringify(response.json));
    latest = response.json;
    if (predicate(latest)) return latest;
    await delay(120);
  }
  throw new Error(
    `Render job did not reach the expected state: ${JSON.stringify(latest)}`,
  );
}

async function createJob(
  projectVersionId: string,
  profile: "preview" | "final" = "preview",
) {
  const result = await api("/render-jobs", "POST", {
    projectVersionId,
    profile,
  });
  expect(result.response.status).toBe(201);
  return result.json;
}

async function importFixtureFont(): Promise<string> {
  const fontRoot = resolve(tempRoot, "font-fixture");
  await mkdir(fontRoot, { recursive: true });
  const python = resolve(workerRoot, ".venv/Scripts/python.exe");
  const buildScript =
    "import sys; from pathlib import Path; from reelforge_worker.font_setup import build_font_bundle; build_font_bundle(Path(sys.argv[1]) / 'storage')";
  await execFileAsync(python, ["-c", buildScript, fontRoot], {
    cwd: workerRoot,
    env: process.env,
    windowsHide: true,
    timeout: 60_000,
  });
  const fontPath = resolve(fontRoot, "storage/fonts/NotoSans-ReelForge.ttf");
  const query = new URLSearchParams({
    kind: "font",
    name: "NotoSans-ReelForge.ttf",
    license: "SIL Open Font License 1.1",
    source: "ReelForge pinned Fontsource Noto Sans OFL fixture",
  });
  const response = await fetch(`${baseUrl}/assets/import?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: new Uint8Array(await readFile(fontPath)),
  });
  const result = (await response.json()) as {
    asset?: { id: string };
    code?: string;
  };
  expect(response.status).toBe(201);
  expect(result.asset?.id).toBeTruthy();
  return result.asset!.id;
}

async function importFixtureCover(): Promise<string> {
  const python = resolve(workerRoot, ".venv/Scripts/python.exe");
  const coverPath = resolve(tempRoot, "planner-cover.png");
  await execFileAsync(
    python,
    [
      "-c",
      "import sys; from PIL import Image; Image.new('RGB', (96, 160), (32, 72, 96)).save(sys.argv[1])",
      coverPath,
    ],
    { cwd: workerRoot, env: process.env, windowsHide: true, timeout: 30_000 },
  );
  const query = new URLSearchParams({
    kind: "image",
    name: "planner-cover.png",
    license: "CC0 synthetic test fixture",
    source: "Generated integration-test cover image",
  });
  const response = await fetch(`${baseUrl}/assets/import?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: new Uint8Array(await readFile(coverPath)),
  });
  const result = (await response.json()) as { asset?: { id: string } };
  expect(response.status).toBe(201);
  expect(result.asset?.id).toBeTruthy();
  return result.asset!.id;
}

beforeAll(async () => {
  const workerPort = await availablePort();
  token = randomUUID() + randomUUID();
  await mkdir(resolve(storageRoot, "database"), { recursive: true });
  await mkdir(resolve(tempRoot, "database"), { recursive: true });
  for (const name of ["assets", "fonts", "jobs", "exports", "temp"])
    await mkdir(resolve(storageRoot, name), { recursive: true });
  const databasePath = resolve(tempRoot, "database/reelforge.db");
  await writeFile(databasePath, new Uint8Array());
  process.env.DATABASE_URL = `file:../../../storage/temp/${tempRoot.split(/[\\/]/).pop()}/database/reelforge.db`;
  process.env.STORAGE_ROOT = storageRoot;
  process.env.INTERNAL_API_TOKEN = token;
  process.env.WORKER_HOST = "127.0.0.1";
  process.env.WORKER_PORT = String(workerPort);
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
  worker = await startWorker(workerPort);
  await openApi();
});

afterAll(async () => {
  socketClient?.disconnect();
  await application?.close();
  if (worker && worker.exitCode === null) {
    worker.kill();
    await Promise.race([
      new Promise((resolveExit) => worker?.once("exit", resolveExit)),
      delay(3_000),
    ]);
  }
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (tempRoot.startsWith(resolve(repositoryRoot, "storage/temp")))
    await rm(tempRoot, { recursive: true, force: true });
});

describe("durable render queue", () => {
  it("accepts the checked-in starter sample as an offline batch import", async () => {
    const content = await readFile(
      resolve(repositoryRoot, "samples/morning-focus.json"),
      "utf8",
    );
    const preview = await api("/batches/preview", "POST", {
      name: "Morning focus sample",
      format: "json",
      profile: "preview",
      content,
    });

    expect(preview.response.status).toBe(201);
    expect(preview.json).toMatchObject({ validCount: 1, invalidCount: 0 });
    expect(preview.json.rows[0].input).toMatchObject({
      reelId: "morning-focus",
      templateSlug: "ancient-wisdom",
    });
  });

  it("previews mixed CSV, queues reviewed reels sequentially, and exports SRT files under each reel ID", async () => {
    const fontAssetId = await importFixtureFont();
    const csv = [
      "reel_id,topic,language,hook,caption,hashtags,duration_seconds,font_asset_id,scene_1_text,scene_1_visual_keywords",
      'reel-night-rain,"night rain in Delhi",English,"Rain changes the city.",A small night story,"#rain #city",5,' +
        fontAssetId +
        ',"Listen between the drops.",rain|streetlights',
      "reel-invalid,wisdom,English,,This row needs a hook,#wisdom,5," +
        fontAssetId +
        ',"One quiet thought",reflection',
      'reel-memories,old memories,Odia,"The old song returns.",A memory held gently,#memories,5,' +
        fontAssetId +
        ',"ସେହି ଗୀତ ଫେରି ଆସେ",old song|memories',
    ].join("\r\n");
    const imported = {
      format: "csv",
      content: csv,
      name: "reviewed reel set",
      profile: "preview",
    };
    const preview = await api("/batches/preview", "POST", imported);
    expect(preview.response.status).toBe(201);
    expect(preview.json).toMatchObject({ validCount: 2, invalidCount: 1 });
    expect(preview.json.rows[0].plan).toMatchObject({
      templateSlug: "midnight-rain",
      totalFrames: 150,
    });
    expect(preview.json.rows[1].errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "hook" })]),
    );
    const beforeJobs = await api("/render-jobs?page=1&pageSize=100");
    const saved = await api("/batches", "POST", imported);
    expect(saved.response.status).toBe(201);
    expect(saved.json.status).toBe("DRAFT");
    expect(saved.json.items.map((item: any) => item.status)).toEqual([
      "READY",
      "INVALID",
      "READY",
    ]);
    const ready = saved.json.items.filter(
      (item: any) => item.status === "READY",
    );
    expect(ready[0].renderJobId).toBeNull();
    const queued = await api(`/batches/${saved.json.id}/enqueue`, "POST", {
      reelIds: ready.map((item: any) => item.reelId),
    });
    expect(queued.response.status).toBe(201);
    expect(queued.json.outcomes.every((item: any) => item.queued)).toBe(true);
    expect(
      queued.json.batch.items.find((item: any) => item.status === "INVALID")
        .errors[0].field,
    ).toBe("hook");
    const afterJobs = await api("/render-jobs?page=1&pageSize=100");
    expect(afterJobs.json.total).toBe((beforeJobs.json.total as number) + 2);

    const completed = await Promise.all(
      ready.map((item: any) =>
        waitForJob(
          queued.json.batch.items.find(
            (batchItem: any) => batchItem.reelId === item.reelId,
          ).renderJobId,
          (job) => job.status === "COMPLETED",
        ),
      ),
    );
    expect(
      new Date(completed[0].attempts[0].startedAt).getTime(),
    ).toBeLessThanOrEqual(
      new Date(completed[1].attempts[0].startedAt).getTime(),
    );
    const finished = await api(`/batches/${saved.json.id}`);
    expect(finished.json.status).toBe("COMPLETED");
    for (const item of finished.json.items.filter(
      (entry: any) => entry.renderJobId,
    )) {
      expect(item.export).toMatchObject({
        reelId: item.reelId,
        captionFileName: `reel-${item.reelId}-captions.srt`,
      });
      const captions = await fetch(
        `http://127.0.0.1:${(application!.getHttpServer().address() as { port: number }).port}${item.export.captionsDownloadUrl}`,
      );
      expect(captions.status).toBe(200);
      expect(captions.headers.get("content-disposition")).toContain(
        `reel-${item.reelId}-captions.srt`,
      );
      const srt = await captions.text();
      expect(srt).toContain("00:00:00,000 --> 00:00:05,000");
      expect(srt).toContain(
        item.reelId === ready[0].reelId
          ? "Listen between the drops."
          : "ସେହି ଗୀତ ଫେରି ଆସେ",
      );
    }

    const duplicate = await api("/batches/preview", "POST", {
      format: "json",
      content: JSON.stringify([{ ...ready[0].input, reelId: undefined }]),
    });
    expect(duplicate.json.invalidCount).toBe(1);
    expect(duplicate.json.rows[0].errors[0].message).toContain(
      "already queued",
    );
  });

  it("plans a week, bundles a real reel with its cover and caption, and aggregates only reported analytics", async () => {
    const fontAssetId = await importFixtureFont();
    const coverAssetId = await importFixtureCover();
    const draftBatch = await api("/batches", "POST", {
      format: "json",
      content: JSON.stringify([
        {
          reelId: "reel-planner-week-one",
          topic: "a quiet plan",
          language: "English",
          hook: "Make room for a better day",
          fontAssetId,
          durationSeconds: 5,
          scenes: [{ text: "Choose one small step", durationSeconds: 5 }],
        },
      ]),
    });
    const batchItem = draftBatch.json.items[0];
    const queued = await api(`/batches/${draftBatch.json.id}/enqueue`, "POST", {
      reelIds: [batchItem.reelId],
    });
    const renderJobId = queued.json.batch.items[0].renderJobId as string;
    const rendered = await waitForJob(
      renderJobId,
      (job) => job.status === "COMPLETED",
    );
    expect(rendered.export).toBeTruthy();

    const firstCreated = await api("/planner/calendar", "POST", {
      title: "Monday inspiration",
      platform: "instagram",
      scheduledAt: "2026-11-23T12:00:00.000Z",
      caption: "A small step still counts.",
      hashtags: ["#focus", "#reels"],
      renderJobId,
    });
    expect(firstCreated.response.status).toBe(201);
    expect(firstCreated.json.status).toBe("DRAFT");
    expect(firstCreated.json.render.export.checksum).toBe(
      rendered.export.checksum,
    );

    const missingCover = await api(
      `/planner/calendar/${firstCreated.json.id}`,
      "PATCH",
      { status: "READY" },
    );
    expect(missingCover.response.status).toBe(400);
    const ready = await api(
      `/planner/calendar/${firstCreated.json.id}`,
      "PATCH",
      { status: "READY", coverAssetId },
    );
    expect(ready.response.status).toBe(200);
    expect(ready.json.status).toBe("READY");

    const bundleResponse = await fetch(
      `${baseUrl}/planner/calendar/${firstCreated.json.id}/bundle`,
    );
    expect(bundleResponse.status).toBe(200);
    expect(bundleResponse.headers.get("content-type")).toContain(
      "application/zip",
    );
    expect(bundleResponse.headers.get("content-disposition")).toContain(
      `reelforge-post-${firstCreated.json.id}.zip`,
    );
    const bundlePath = resolve(tempRoot, "planner-publishing-bundle.zip");
    await writeFile(
      bundlePath,
      new Uint8Array(await bundleResponse.arrayBuffer()),
    );
    const inspectZip = [
      "import json, sys; from zipfile import ZipFile",
      "z=ZipFile(sys.argv[1]); names=sorted(z.namelist())",
      "video=z.read('reel.mp4'); cover=z.read('cover.png')",
      "post=json.loads(z.read('post.json'))",
      "print(json.dumps({'names':names,'videoHasMp4Header':video[4:8] == b'ftyp','coverIsPng':cover.startswith(bytes.fromhex('89504e470d0a1a0a')),'caption':z.read('caption.txt').decode(),'post':post}))",
    ].join("; ");
    const inspected = await execFileAsync(
      resolve(workerRoot, ".venv/Scripts/python.exe"),
      ["-c", inspectZip, bundlePath],
      { cwd: workerRoot, env: process.env, windowsHide: true, timeout: 30_000 },
    );
    const bundle = JSON.parse(inspected.stdout) as {
      names: string[];
      videoHasMp4Header: boolean;
      coverIsPng: boolean;
      caption: string;
      post: { platform: string; renderJobId: string };
    };
    expect(bundle.names).toEqual([
      "caption.txt",
      "cover.png",
      "post.json",
      "reel.mp4",
    ]);
    expect(bundle.videoHasMp4Header).toBe(true);
    expect(bundle.coverIsPng).toBe(true);
    expect(bundle.caption).toBe(
      "A small step still counts.\n\n#focus #reels\n",
    );
    expect(bundle.post).toMatchObject({
      platform: "instagram",
      renderJobId,
      exportChecksum: rendered.export.checksum,
    });

    const firstPublished = await api(
      `/planner/calendar/${firstCreated.json.id}`,
      "PATCH",
      {
        status: "PUBLISHED",
        publishedUrl: "https://social.example/posts/monday-focus",
        publishedAt: "2026-11-24T10:00:00.000Z",
      },
    );
    expect(firstPublished.response.status).toBe(200);
    const firstMetrics = await api(
      `/planner/calendar/${firstCreated.json.id}/analytics`,
      "POST",
      {
        reach: 100,
        watchTimeSeconds: 600,
        saves: 4,
        shares: 5,
        followersGained: 10,
      },
    );
    expect(firstMetrics.json.reach).toBe(100);

    const secondCreated = await api("/planner/calendar", "POST", {
      title: "Wednesday short version",
      platform: "tiktok",
      scheduledAt: "2026-11-25T12:00:00.000Z",
      caption: "One small step changes the pace.",
      hashtags: ["#tiktok", "#habits"],
      renderJobId,
      coverAssetId,
    });
    const secondReady = await api(
      `/planner/calendar/${secondCreated.json.id}`,
      "PATCH",
      { status: "READY" },
    );
    expect(secondReady.json.status).toBe("READY");
    const secondPublished = await api(
      `/planner/calendar/${secondCreated.json.id}`,
      "PATCH",
      {
        status: "PUBLISHED",
        publishedUrl: "https://social.example/posts/wednesday-step",
        publishedAt: "2026-11-26T10:00:00.000Z",
      },
    );
    expect(secondPublished.json.caption).toBe(
      "One small step changes the pace.",
    );
    await api(`/planner/calendar/${secondCreated.json.id}/analytics`, "POST", {
      reach: null,
      saves: 2,
    });

    const range = "from=2026-11-23&to=2026-11-29";
    const calendar = await api(`/planner/calendar?${range}`);
    expect(calendar.json.items).toHaveLength(2);
    expect(calendar.json.items.map((item: any) => item.platform)).toEqual([
      "instagram",
      "tiktok",
    ]);
    const dashboard = await api(`/planner/analytics?${range}`);
    expect(dashboard.json).toMatchObject({
      publishedEntries: 2,
      metrics: {
        reach: {
          value: 100,
          knownEntries: 1,
          totalEntries: 2,
          complete: false,
        },
        saves: {
          value: 6,
          knownEntries: 2,
          totalEntries: 2,
          complete: true,
        },
      },
      followerConversionRatePercent: {
        value: 10,
        eligibleEntries: 1,
        totalEntries: 2,
      },
    });
    expect(dashboard.json.metrics.reach.value).not.toBe(0);
    const csv = await fetch(`${baseUrl}/planner/exports.csv?${range}`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-disposition")).toContain(".csv");
    const csvText = await csv.text();
    expect(csvText).toContain("instagram");
    expect(csvText).toContain("tiktok");
    expect(csvText).toContain("A small step still counts.");
    expect(csvText).toContain('"100","600","4","5","10"');
    const tiktokRow = csvText
      .split("\r\n")
      .find((line) => line.includes("Wednesday short version"));
    expect(tiktokRow).toContain(',,"2",,');

    const localMidnightDraft = await api("/planner/calendar", "POST", {
      title: "Local midnight post",
      platform: "youtube-shorts",
      scheduledAt: "2026-11-22T20:00:00.000Z",
      caption: "A post just after midnight in India.",
      hashtags: [],
    });
    const localDay = await api(
      "/planner/calendar?from=2026-11-23&to=2026-11-23&timezoneOffsetMinutes=-330",
    );
    expect(
      localDay.json.items.some(
        (item: any) => item.id === localMidnightDraft.json.id,
      ),
    ).toBe(true);
    const utcDay = await api("/planner/calendar?from=2026-11-23&to=2026-11-23");
    expect(
      utcDay.json.items.some(
        (item: any) => item.id === localMidnightDraft.json.id,
      ),
    ).toBe(false);

    const deleteCover = await api(`/assets/${coverAssetId}`, "DELETE");
    expect(deleteCover.response.status).toBe(409);
    expect(deleteCover.json.code).toBe("ASSET_IN_USE");
  });

  it("cancels a batch render and retries failed batch rows with a new render attempt", async () => {
    const fontAssetId = await importFixtureFont();
    const queue = application!.get(RenderQueueService);
    await queue.onModuleDestroy();
    const cancelBatch = await api("/batches", "POST", {
      format: "json",
      content: JSON.stringify([
        {
          reelId: "reel-cancel-active",
          topic: "quiet scene",
          language: "English",
          hook: "A long preview that will be cancelled",
          fontAssetId,
          durationSeconds: 10,
          scenes: [{ text: "Keep going slowly" }],
        },
      ]),
    });
    const cancelItem = cancelBatch.json.items[0];
    const enqueued = await api(
      `/batches/${cancelBatch.json.id}/enqueue`,
      "POST",
      { reelIds: [cancelItem.reelId] },
    );
    const cancelJobId = enqueued.json.batch.items[0].renderJobId;
    const cancelled = await api(
      `/batches/${cancelBatch.json.id}/cancel`,
      "POST",
    );
    expect(cancelled.response.status).toBe(201);
    const cancelledJob = await waitForJob(
      cancelJobId,
      (job) => job.status === "CANCELLED",
    );
    expect(cancelledJob.export).toBeNull();
    expect(cancelled.json.status).toBe("CANCELLED");
    queue.start();

    const failedBatch = await api("/batches", "POST", {
      format: "json",
      content: JSON.stringify([
        {
          reelId: "reel-retry-font",
          topic: "font failure",
          language: "English",
          hook: "\uE000",
          fontAssetId,
          durationSeconds: 5,
          scenes: [
            {
              text: "This fixture uses a glyph missing from the licensed font",
            },
          ],
        },
      ]),
    });
    const failedItem = failedBatch.json.items[0];
    const failedEnqueue = await api(
      `/batches/${failedBatch.json.id}/enqueue`,
      "POST",
      { reelIds: [failedItem.reelId] },
    );
    const failedJobId = failedEnqueue.json.batch.items[0].renderJobId;
    const failed = await waitForJob(
      failedJobId,
      (job) => job.status === "FAILED",
    );
    expect(failed.error.code).toMatch(/GLYPH|FONT/);
    const retry = await api(`/batches/${failedBatch.json.id}/retry`, "POST");
    expect(retry.response.status).toBe(201);
    expect(retry.json.outcomes).toEqual([
      { reelId: failedItem.reelId, retried: true },
    ]);
    const retried = await waitForJob(
      failedJobId,
      (job) => job.status === "FAILED" && job.attemptCount === 2,
    );
    expect(retried.attempts).toHaveLength(2);
    expect(retried.attempts[0].id).not.toBe(retried.attempts[1].id);
  });

  it("runs attempts sequentially, persists progress through API reconnect, and exposes verified exports", async () => {
    const created = await api("/projects", "POST", {
      name: "Queue acceptance",
    });
    expect(created.response.status).toBe(201);
    const projectId = String(created.json.id);
    const manifest = {
      ...created.json.latestVersion.manifest,
      composition: { width: 360, height: 640, fps: 30, durationFrames: 120 },
    };
    const version = await api(`/projects/${projectId}/versions`, "POST", {
      manifest,
    });
    expect(version.response.status).toBe(201);
    const versionId = String(version.json.id);

    const first = await createJob(versionId);
    const second = await createJob(versionId);
    const firstDone = await waitForJob(
      first.id,
      (job) => job.status === "COMPLETED",
    );
    const secondDone = await waitForJob(
      second.id,
      (job) => job.status === "COMPLETED",
    );
    expect(firstDone.attemptCount).toBe(1);
    expect(secondDone.attemptCount).toBe(1);
    expect(firstDone.attempts[0].finishedAt).not.toBeNull();
    expect(
      new Date(firstDone.attempts[0].finishedAt).getTime(),
    ).toBeLessThanOrEqual(new Date(secondDone.attempts[0].startedAt).getTime());
    expect(firstDone.export.id).not.toBe(secondDone.export.id);
    expect(firstDone.export.downloadUrl).not.toBe(
      secondDone.export.downloadUrl,
    );
    expect(firstDone.export.metadata).toMatchObject({
      width: 360,
      height: 640,
      fps: 30,
    });

    const range = await fetch(
      `${baseUrl.replace("/api/v1", "")}${firstDone.export.downloadUrl}`,
      {
        headers: { Range: "bytes=0-31" },
      },
    );
    expect(range.status).toBe(206);
    expect((await range.arrayBuffer()).byteLength).toBe(32);

    const reconnectManifest = {
      ...manifest,
      composition: { width: 360, height: 640, fps: 30, durationFrames: 1800 },
    };
    const reconnectVersion = await api(
      `/projects/${projectId}/versions`,
      "POST",
      {
        manifest: reconnectManifest,
      },
    );
    socketClient = await connectSocket();
    const progressEvents: Array<Record<string, unknown>> = [];
    const statusEvents: Array<Record<string, unknown>> = [];
    socketClient.on("render.progress", (event: Record<string, unknown>) =>
      progressEvents.push(event),
    );
    socketClient.on("render.status", (event: Record<string, unknown>) =>
      statusEvents.push(event),
    );
    const reconnectJob = await createJob(
      String(reconnectVersion.json.id),
      "preview",
    );
    const rendering = await waitForJob(
      reconnectJob.id,
      (job) => job.status === "RENDERING" && job.progress > 0,
    );
    await delay(100);
    expect(
      progressEvents.some((event) => event.jobId === reconnectJob.id),
    ).toBe(true);
    expect(statusEvents.some((event) => event.jobId === reconnectJob.id)).toBe(
      true,
    );
    const savedSequence = rendering.sequence;
    socketClient.disconnect();
    socketClient = undefined;
    await application?.close();
    application = undefined;
    const workerAttemptId = String(rendering.attempts[0].id);
    const deadline = Date.now() + 90_000;
    let workerResult: Record<string, any> = {};
    while (Date.now() < deadline) {
      const response = await fetch(
        `${process.env.WORKER_HOST ? `http://${process.env.WORKER_HOST}:${process.env.WORKER_PORT}` : ""}/internal/render/${workerAttemptId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (response.ok) {
        workerResult = (await response.json()) as Record<string, any>;
        if (workerResult.status === "COMPLETED") break;
      }
      await delay(150);
    }
    expect(workerResult.status).toBe("COMPLETED");
    await openApi();
    const reconnected = await waitForJob(
      reconnectJob.id,
      (job) => job.status === "COMPLETED",
    );
    expect(reconnected.sequence).toBeGreaterThan(savedSequence);
    expect(reconnected.attemptCount).toBe(1);
    expect(reconnected.attempts).toHaveLength(1);
    expect(reconnected.export.id).toBeTruthy();
  });

  it("renders the editor text position and frame interval into the matching preview frames", async () => {
    const imagePath = resolve(tempRoot, "editor-green-fixture.png");
    await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=green:s=360x640:d=1",
        "-frames:v",
        "1",
        "-threads",
        "1",
        "-y",
        imagePath,
      ],
      { windowsHide: true, timeout: 30_000 },
    );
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
          workerRoot,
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
    const importAsset = async (kind: "image" | "font", path: string) => {
      const fileName = path.split(/[\\/]/).pop() ?? `fixture.${kind}`;
      const query = new URLSearchParams({
        kind,
        name: fileName,
        license:
          kind === "font"
            ? "SIL Open Font License 1.1"
            : "Synthetic generated fixture",
        source:
          kind === "font"
            ? "Noto Sans, Fontsource OFL bundle"
            : "Generated with FFmpeg color filter",
      });
      const response = await fetch(`${baseUrl}/assets/import?${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: new Uint8Array(await readFile(path)),
      });
      const result = (await response.json()) as {
        asset?: { id: string };
        code?: string;
      };
      expect(response.status).toBe(201);
      expect(result.asset?.id).toBeTruthy();
      return result.asset!.id;
    };
    const imageId = await importAsset("image", imagePath);
    const fontId = await importAsset("font", fontPath);
    const created = await api("/projects", "POST", {
      name: "Editor parity fixture",
    });
    const projectId = String(created.json.id);
    const manifest = {
      ...created.json.latestVersion.manifest,
      composition: { width: 360, height: 640, fps: 30, durationFrames: 120 },
      tracks: [
        {
          id: randomUUID(),
          type: "image",
          zIndex: 0,
          startFrame: 0,
          durationFrames: 120,
          assetId: imageId,
          sourceStartFrame: 0,
          fit: "cover",
          transform: { x: 0, y: 0, scale: 1, rotation: 0 },
          effects: [],
        },
        {
          id: randomUUID(),
          type: "text",
          zIndex: 1,
          startFrame: 30,
          durationFrames: 30,
          content: "OK",
          fontAssetId: fontId,
          fontSize: 40,
          color: "#ff0000",
          alignment: "center",
          position: { x: 0.25, y: 0.75 },
          maxWidth: 0.3,
          animation: "none",
        },
      ],
    };
    const version = await api(`/projects/${projectId}/versions`, "POST", {
      manifest,
    });
    expect(version.response.status).toBe(201);
    const job = await createJob(String(version.json.id));
    const completed = await waitForJob(
      job.id,
      (value) => value.status === "COMPLETED",
    );
    expect(completed.export.metadata).toMatchObject({
      width: 360,
      height: 640,
      fps: 30,
    });
    const output = resolve(tempRoot, "editor-parity.mp4");
    const download = await fetch(
      `${baseUrl.replace("/api/v1", "")}${completed.export.downloadUrl}`,
    );
    expect(download.status).toBe(200);
    await writeFile(output, new Uint8Array(await download.arrayBuffer()));
    const frames = [20, 40, 65].map((frame) =>
      resolve(tempRoot, `editor-parity-${frame}.png`),
    );
    for (const [index, frame] of [20, 40, 65].entries()) {
      await execFileAsync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          output,
          "-vf",
          `select=eq(n\\,${frame})`,
          "-vsync",
          "0",
          "-frames:v",
          "1",
          "-y",
          frames[index]!,
        ],
        { windowsHide: true, timeout: 30_000 },
      );
    }
    const python = resolve(workerRoot, ".venv/Scripts/python.exe");
    const analysis = await execFileAsync(
      python,
      [
        "-c",
        "from PIL import Image\nimport sys\npaths=sys.argv[1:]\nimages=[Image.open(path).convert('RGB') for path in paths]\nroi=(0,400,180,550)\ndef red_pixels(image):\n crop=image.crop(roi)\n points=[(x,y) for y in range(crop.height) for x in range(crop.width) if (p:=crop.getpixel((x,y)))[0]>150 and p[1]<110 and p[2]<120]\n return len(points), (roi[0]+min(x for x,y in points), roi[1]+min(y for x,y in points), roi[0]+max(x for x,y in points), roi[1]+max(y for x,y in points)) if points else None\ncounts=[red_pixels(image) for image in images]\nprint(counts)\nassert counts[0][0] == 0 and counts[2][0] == 0, 'Text must be absent before frame 30 and from frame 60 onward'\nassert counts[1][0] > 50, 'Text must be present during frames 30 through 59'\nleft,top,right,bottom=counts[1][1]\nassert 55 <= (left+right)/2 <= 125, 'Rendered text is not near the editor x position'\nassert 440 <= top < bottom <= 535, 'Rendered text is not near the editor y position'",
        ...frames,
      ],
      {
        cwd: repositoryRoot,
        env: process.env,
        windowsHide: true,
        timeout: 30_000,
      },
    );
    expect(analysis.stdout).toMatch(/\(/);
  });

  it("cancels queued and active jobs and allows an explicit retry with a new attempt ID", async () => {
    const project = await api("/projects", "POST", { name: "Queue controls" });
    const projectId = String(project.json.id);
    const longManifest = {
      ...project.json.latestVersion.manifest,
      composition: { width: 360, height: 640, fps: 30, durationFrames: 1800 },
    };
    const version = await api(`/projects/${projectId}/versions`, "POST", {
      manifest: longManifest,
    });
    const first = await createJob(String(version.json.id), "final");
    const queued = await createJob(String(version.json.id), "preview");
    const queuedCancel = await api(`/render-jobs/${queued.id}/cancel`, "POST");
    expect(queuedCancel.json.status).toBe("CANCELLED");
    const active = await waitForJob(
      first.id,
      (job) => job.status === "RENDERING" && job.progress > 0,
    );
    expect(active.attemptCount).toBe(1);
    const activeCancel = await api(`/render-jobs/${first.id}/cancel`, "POST");
    expect(activeCancel.json.cancelRequested).toBe(true);
    const cancelled = await waitForJob(
      first.id,
      (job) => job.status === "CANCELLED",
    );
    expect(cancelled.export).toBeNull();

    const textManifest = {
      ...project.json.latestVersion.manifest,
      composition: { width: 360, height: 640, fps: 30, durationFrames: 120 },
      tracks: [
        {
          id: randomUUID(),
          type: "text",
          zIndex: 0,
          startFrame: 0,
          durationFrames: 120,
          content: "Retry verification",
          fontAssetId: null,
          fontSize: 32,
          color: "#ffffff",
          alignment: "center",
          position: { x: 0.5, y: 0.5 },
          maxWidth: 0.9,
          animation: "none",
        },
      ],
    };
    const textVersion = await api(`/projects/${projectId}/versions`, "POST", {
      manifest: textManifest,
    });
    const failed = await createJob(String(textVersion.json.id));
    const failedDone = await waitForJob(
      failed.id,
      (job) => job.status === "FAILED",
    );
    expect(failedDone.error.code).toBe("FONT_MISSING");
    const retryResponse = await api(`/render-jobs/${failed.id}/retry`, "POST");
    expect(retryResponse.response.status).toBe(201);
    const retried = await waitForJob(
      failed.id,
      (job) => job.status === "FAILED" && job.attemptCount === 2,
    );
    expect(retried.attempts).toHaveLength(2);
    expect(retried.attempts[0].id).not.toBe(retried.attempts[1].id);
    expect(retried.export).toBeNull();
  });

  it("fails a render that exceeds the configured queue timeout without recording an export", async () => {
    const project = await api("/projects", "POST", {
      name: "Timeout acceptance",
    });
    const projectId = String(project.json.id);
    const longManifest = {
      ...project.json.latestVersion.manifest,
      composition: { width: 360, height: 640, fps: 30, durationFrames: 1800 },
    };
    const version = await api(`/projects/${projectId}/versions`, "POST", {
      manifest: longManifest,
    });
    const job = await createJob(String(version.json.id), "final");
    await waitForJob(job.id, (current) => current.status === "RENDERING");
    await application!.get(DatabaseService).renderJob.update({
      where: { id: job.id },
      data: { startedAt: new Date(Date.now() - 20 * 60 * 1000) },
    });
    const timedOut = await waitForJob(
      job.id,
      (current) => current.status === "FAILED",
    );
    expect(timedOut.error.code).toBe("RENDER_TIMEOUT");
    expect(timedOut.export).toBeNull();
  });
});
