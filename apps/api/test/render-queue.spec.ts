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
