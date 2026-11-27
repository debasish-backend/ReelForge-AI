import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseService } from "../database.service";
import { RenderEventsService } from "./render-events.service";
import { createRenderJobSchema } from "./render-job.schemas";
import type { RenderJobState } from "./render-job.schemas";

const execFileAsync = promisify(execFile);
const SLOT = "default";
const ACTIVE: RenderJobState[] = ["PREPARING", "RENDERING", "VALIDATING"];
const TERMINAL: RenderJobState[] = ["COMPLETED", "FAILED", "CANCELLED"];
const STATUS_FILE_SCHEMA = new Ajv2020({
  allErrors: true,
  strict: true,
  strictRequired: false,
});
addFormats(STATUS_FILE_SCHEMA);
const manifestSchema = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../packages/render-schema/manifest.schema.json",
    ),
    "utf8",
  ),
) as object;
const manifestV2Schema = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../packages/render-schema/manifest-v2.schema.json",
    ),
    "utf8",
  ),
) as object;
const validateV1 = STATUS_FILE_SCHEMA.compile(manifestSchema);
const validateV2 = STATUS_FILE_SCHEMA.compile(manifestV2Schema);

type AssetReference = { relativePath: string; sha256: string };
type WorkerStatus = {
  jobId: string;
  status: RenderJobState;
  progress: number;
  sequence: number;
  output?: string | null;
  error?: { code: string; message: string } | null;
};
type JobWithRelations = Prisma.RenderJobGetPayload<{
  include: { attempts: true; export: true };
}>;

function parseJson<T>(value: string, label: string): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new ConflictException({
      code: "RENDER_SNAPSHOT_CORRUPT",
      message: `Stored ${label} snapshot could not be read`,
    });
  }
}

function manifestAssetKinds(value: unknown): Map<string, string> {
  const version =
    value && typeof value === "object" && "schemaVersion" in value
      ? value.schemaVersion
      : undefined;
  const validator = version === 2 ? validateV2 : validateV1;
  if (!validator(value)) {
    throw new BadRequestException({
      code: "INVALID_RENDER_MANIFEST",
      message: "The selected project version has an invalid render manifest",
      details: (validator.errors ?? []).map(
        (error) =>
          `${error.instancePath || "/"} ${error.message ?? "is invalid"}`,
      ),
    });
  }
  const manifest = value as {
    projectId: string;
    tracks: Array<Record<string, unknown>>;
  };
  const references = new Map<string, string>();
  const add = (id: unknown, kind: string) => {
    if (typeof id !== "string") {
      throw new BadRequestException({
        code: "INVALID_RENDER_MANIFEST",
        message: "A render track is missing an asset ID",
      });
    }
    const previous = references.get(id);
    if (previous && previous !== kind) {
      throw new BadRequestException({
        code: "INVALID_RENDER_MANIFEST",
        message: "One asset cannot be used as two different media kinds",
      });
    }
    references.set(id, kind);
  };
  for (const track of manifest.tracks) {
    if (["video", "image", "audio"].includes(String(track.type))) {
      add(track.assetId, String(track.type));
    } else if (track.type === "text" && track.fontAssetId !== null) {
      add(track.fontAssetId, "font");
    }
  }
  return references;
}

function containedPath(root: string, storedPath: string): string {
  if (!storedPath || isAbsolute(storedPath)) {
    throw new BadRequestException({
      code: "ASSET_PATH_INVALID",
      message: "A referenced asset has an unsafe storage path",
    });
  }
  const candidate = resolve(root, storedPath);
  const rel = relative(root, candidate);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new BadRequestException({
      code: "ASSET_PATH_INVALID",
      message: "A referenced asset path escapes local storage",
    });
  }
  return candidate;
}

@Injectable()
export class RenderQueueService implements OnModuleDestroy {
  private readonly logger = new Logger(RenderQueueService.name);
  private readonly root: string;
  private readonly workerOrigin: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private stopping = true;
  private maintenancePaused = false;
  private cycleRunning = false;
  private timer?: NodeJS.Timeout;
  private lastCycleWarningAt = 0;

  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
    private readonly events: RenderEventsService,
  ) {
    this.root = config.getOrThrow<string>("STORAGE_ROOT");
    if (!isAbsolute(this.root))
      throw new Error("STORAGE_ROOT must be absolute");
    const host = config.get<string>("WORKER_HOST", "127.0.0.1");
    const port = Number(config.get<string | number>("WORKER_PORT", 8001));
    if (!["127.0.0.1", "localhost"].includes(host))
      throw new Error("WORKER_HOST must bind to loopback");
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      throw new Error("WORKER_PORT is invalid");
    this.workerOrigin = `http://${host}:${port}`;
    // The production entrypoint validates this before Nest starts; unit modules may omit it.
    this.token = config.get<string>("INTERNAL_API_TOKEN", "");
    const configuredTimeout = Number(
      config.get<string | number>("RENDER_TIMEOUT_MS", 16 * 60 * 1000),
    );
    this.timeoutMs = Number.isInteger(configuredTimeout)
      ? Math.max(60_000, Math.min(configuredTimeout, 3 * 60 * 60 * 1000))
      : 16 * 60 * 1000;
  }

  start(): void {
    if (!this.stopping) return;
    this.stopping = false;
    void this.pump();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private async pump(): Promise<void> {
    if (this.stopping) return;
    try {
      await this.processNext();
    } catch (error) {
      if (Date.now() - this.lastCycleWarningAt >= 30_000) {
        this.lastCycleWarningAt = Date.now();
        this.logger.warn(
          `Queue cycle deferred (${error instanceof Error ? error.name : "unknown error"})`,
        );
      }
    } finally {
      if (!this.stopping) {
        this.timer = setTimeout(() => void this.pump(), 400);
        this.timer.unref();
      }
    }
  }

  /** Process one reconciliation or dispatch step. Safe to call from the scheduler and tests. */
  async processNext(): Promise<void> {
    if (this.maintenancePaused || this.cycleRunning) return;
    this.cycleRunning = true;
    try {
      await this.processNextCycle();
    } finally {
      this.cycleRunning = false;
    }
  }

  private async processNextCycle(): Promise<void> {
    const active = await this.database.renderJob.findFirst({
      where: { workerSlot: SLOT },
      include: {
        attempts: { orderBy: { number: "desc" }, take: 1 },
        export: true,
      },
    });
    if (active) {
      await this.reconcileActive(active as JobWithRelations);
      return;
    }
    const claimed = await this.claimNext();
    if (claimed) await this.reconcileActive(claimed);
  }

  async pauseForMaintenance(): Promise<() => void> {
    this.maintenancePaused = true;
    const deadline = Date.now() + 10_000;
    while (this.cycleRunning && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    if (this.cycleRunning) {
      this.maintenancePaused = false;
      throw new ConflictException({
        code: "QUEUE_BUSY",
        message: "The render queue did not reach a safe maintenance point",
      });
    }
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      this.maintenancePaused = false;
    };
  }

  async create(value: unknown) {
    const parsed = createRenderJobSchema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException({
        code: "INVALID_RENDER_REQUEST",
        message: "Choose a project version and valid export profile",
        details: parsed.error.issues,
      });
    }
    const version = await this.database.projectVersion.findUnique({
      where: { id: parsed.data.projectVersionId },
      include: { project: true },
    });
    if (!version) {
      throw new NotFoundException({
        code: "PROJECT_VERSION_NOT_FOUND",
        message: "Project version was not found",
      });
    }
    const manifest = parseJson<unknown>(version.manifest, "project manifest");
    if (
      manifest === null ||
      typeof manifest !== "object" ||
      (manifest as { projectId?: unknown }).projectId !== version.projectId
    ) {
      throw new BadRequestException({
        code: "INVALID_RENDER_MANIFEST",
        message: "The selected project version does not match its project",
      });
    }
    const references = manifestAssetKinds(manifest);
    const assets = references.size
      ? await this.database.asset.findMany({
          where: { id: { in: [...references.keys()] } },
        })
      : [];
    if (assets.length !== references.size) {
      throw new BadRequestException({
        code: "RENDER_ASSET_MISSING",
        message: "A project asset referenced by this version is unavailable",
      });
    }
    const resolvedAssets: Record<string, AssetReference> = {};
    for (const asset of assets) {
      if (references.get(asset.id) !== asset.kind) {
        throw new BadRequestException({
          code: "RENDER_ASSET_KIND_MISMATCH",
          message: "A project asset no longer matches its manifest track",
        });
      }
      const file = containedPath(this.root, asset.storagePath);
      let actual: string;
      try {
        actual = await realpath(file);
      } catch {
        throw new BadRequestException({
          code: "RENDER_ASSET_MISSING",
          message: `The local asset “${asset.displayName}” is missing`,
        });
      }
      const rel = relative(this.root, actual);
      if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new BadRequestException({
          code: "ASSET_PATH_INVALID",
          message: "A referenced asset resolves outside local storage",
        });
      }
      const info = await stat(actual);
      if (!info.isFile() || info.size !== asset.sizeBytes) {
        throw new BadRequestException({
          code: "RENDER_ASSET_INVALID",
          message: `The local asset “${asset.displayName}” changed after import`,
        });
      }
      resolvedAssets[asset.id] = {
        relativePath: rel.split(sep).join("/"),
        sha256: asset.checksum,
      };
    }
    const id = randomUUID();
    const created = await this.database.renderJob.create({
      data: {
        id,
        projectVersionId: version.id,
        projectName: version.project.name,
        versionNumber: version.version,
        profile: parsed.data.profile,
        manifestSnapshot: JSON.stringify(manifest),
        resolvedAssetsSnapshot: JSON.stringify(resolvedAssets),
        status: "QUEUED",
        assetUsages: {
          create: assets.map((asset) => ({
            asset: { connect: { id: asset.id } },
          })),
        },
      },
      include: { attempts: true, export: true },
    });
    this.emitStatus(created as JobWithRelations);
    return this.serialize(created as JobWithRelations);
  }

  async list(query: { page: number; pageSize: number; status?: string }) {
    const where = query.status ? { status: query.status } : {};
    const [rows, total] = await this.database.$transaction([
      this.database.renderJob.findMany({
        where,
        include: { attempts: { orderBy: { number: "asc" } }, export: true },
        orderBy: { createdAt: "desc" },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.database.renderJob.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.serialize(row as JobWithRelations)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async get(jobIdValue: string) {
    const jobId = this.parseId(jobIdValue);
    const job = await this.database.renderJob.findUnique({
      where: { id: jobId },
      include: { attempts: { orderBy: { number: "asc" } }, export: true },
    });
    if (!job)
      throw new NotFoundException({
        code: "RENDER_JOB_NOT_FOUND",
        message: "Render job was not found",
      });
    return this.serialize(job as JobWithRelations);
  }

  async cancel(jobIdValue: string) {
    const jobId = this.parseId(jobIdValue);
    const result = await this.database.$transaction(async (transaction) => {
      const job = await transaction.renderJob.findUnique({
        where: { id: jobId },
        include: { export: true },
      });
      if (!job)
        throw new NotFoundException({
          code: "RENDER_JOB_NOT_FOUND",
          message: "Render job was not found",
        });
      if (job.status === "QUEUED") {
        const updated = await transaction.renderJob.update({
          where: { id: jobId },
          data: {
            status: "CANCELLED",
            cancelRequested: true,
            completedAt: new Date(),
            sequence: { increment: 1 },
          },
          include: { attempts: { orderBy: { number: "asc" } }, export: true },
        });
        await transaction.renderJobAsset.deleteMany({
          where: { renderJobId: jobId },
        });
        return updated;
      }
      if (ACTIVE.includes(job.status as RenderJobState)) {
        await transaction.renderJob.updateMany({
          where: { id: jobId, status: { in: ACTIVE } },
          data: { cancelRequested: true, sequence: { increment: 1 } },
        });
      }
      return transaction.renderJob.findUniqueOrThrow({
        where: { id: jobId },
        include: { attempts: { orderBy: { number: "asc" } }, export: true },
      });
    });
    this.emitStatus(result as JobWithRelations);
    return this.serialize(result as JobWithRelations);
  }

  async retry(jobIdValue: string) {
    const jobId = this.parseId(jobIdValue);
    const result = await this.database.$transaction(async (transaction) => {
      const job = await transaction.renderJob.findUnique({
        where: { id: jobId },
        include: { export: true },
      });
      if (!job)
        throw new NotFoundException({
          code: "RENDER_JOB_NOT_FOUND",
          message: "Render job was not found",
        });
      if (job.status !== "FAILED" || job.export) {
        throw new ConflictException({
          code: "RENDER_JOB_NOT_RETRYABLE",
          message: "Only failed jobs without an export can be retried",
        });
      }
      const updated = await transaction.renderJob.updateMany({
        where: { id: jobId, status: "FAILED", workerSlot: null },
        data: {
          status: "QUEUED",
          progress: 0,
          cancelRequested: false,
          errorCode: null,
          errorMessage: null,
          completedAt: null,
          sequence: { increment: 1 },
        },
      });
      if (!updated.count)
        throw new ConflictException({
          code: "RENDER_JOB_NOT_RETRYABLE",
          message: "Render job state changed before retry was accepted",
        });
      return transaction.renderJob.findUniqueOrThrow({
        where: { id: jobId },
        include: { attempts: { orderBy: { number: "asc" } }, export: true },
      });
    });
    this.emitStatus(result as JobWithRelations);
    return this.serialize(result as JobWithRelations);
  }

  async resolveExport(jobIdValue: string) {
    const jobId = this.parseId(jobIdValue);
    const exportRecord = await this.database.export.findUnique({
      where: { renderJobId: jobId },
    });
    if (!exportRecord)
      throw new NotFoundException({
        code: "EXPORT_NOT_FOUND",
        message: "This render job has no completed export",
      });
    const file = containedPath(this.root, exportRecord.relativePath);
    let actual: string;
    try {
      actual = await realpath(file);
    } catch {
      throw new NotFoundException({
        code: "EXPORT_FILE_MISSING",
        message: "The export file is no longer available",
      });
    }
    const rel = relative(resolve(this.root), actual);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      throw new ConflictException({
        code: "EXPORT_PATH_INVALID",
        message: "Export path resolves outside local storage",
      });
    return { export: exportRecord, path: actual, name: basename(actual) };
  }

  private async claimNext(): Promise<JobWithRelations | null> {
    try {
      return await this.database.$transaction(async (transaction) => {
        const next = await transaction.renderJob.findFirst({
          where: { status: "QUEUED", workerSlot: null },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        if (!next) return null;
        const claimed = await transaction.renderJob.updateMany({
          where: { id: next.id, status: "QUEUED", workerSlot: null },
          data: {
            status: "PREPARING",
            workerSlot: SLOT,
            progress: 0,
            sequence: { increment: 1 },
            attemptCount: { increment: 1 },
            startedAt: new Date(),
            completedAt: null,
            cancelRequested: false,
            errorCode: null,
            errorMessage: null,
          },
        });
        if (!claimed.count) return null;
        const attemptId = randomUUID();
        await transaction.renderAttempt.create({
          data: {
            id: attemptId,
            renderJobId: next.id,
            number: next.attemptCount + 1,
            status: "PREPARING",
            progress: 0,
            sequence: 0,
          },
        });
        return transaction.renderJob.findUniqueOrThrow({
          where: { id: next.id },
          include: {
            attempts: { orderBy: { number: "desc" }, take: 1 },
            export: true,
          },
        }) as Promise<JobWithRelations>;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2002", "P2034"].includes(error.code)
      )
        return null;
      throw error;
    }
  }

  private async reconcileActive(job: JobWithRelations): Promise<void> {
    const attempt = job.attempts[0];
    if (!attempt) {
      await this.finishFailure(
        job.id,
        null,
        "QUEUE_ATTEMPT_MISSING",
        "The active job has no attempt record",
      );
      return;
    }
    if (
      !job.cancelRequested &&
      job.startedAt &&
      Date.now() - job.startedAt.getTime() > this.timeoutMs
    ) {
      await this.database.renderJob.updateMany({
        where: { id: job.id, workerSlot: SLOT, cancelRequested: false },
        data: {
          cancelRequested: true,
          errorCode: "RENDER_TIMEOUT",
          errorMessage: "Render exceeded the configured queue timeout",
          sequence: { increment: 1 },
        },
      });
      job.cancelRequested = true;
      job.errorCode = "RENDER_TIMEOUT";
      job.errorMessage = "Render exceeded the configured queue timeout";
    }
    const workerStatus = await this.getWorkerStatus(attempt.id);
    if (workerStatus === "unavailable") return;
    if (!workerStatus) {
      if (job.cancelRequested) {
        const timedOut = job.errorCode === "RENDER_TIMEOUT";
        await this.finishFailure(
          job.id,
          attempt.id,
          timedOut ? "RENDER_TIMEOUT" : undefined,
          timedOut ? (job.errorMessage ?? "Render timed out") : undefined,
          timedOut ? "FAILED" : "CANCELLED",
        );
        return;
      }
      await this.submitAttempt(job, attempt.id);
      return;
    }
    if (TERMINAL.includes(workerStatus.status)) {
      if (workerStatus.status === "COMPLETED") {
        try {
          await this.finishSuccess(job, attempt.id, workerStatus);
        } catch (error) {
          if (!(error instanceof QueueFailure)) throw error;
          await this.finishFailure(
            job.id,
            attempt.id,
            error.code,
            error.message,
          );
        }
        return;
      }
      const state =
        workerStatus.status === "CANCELLED"
          ? job.errorCode === "RENDER_TIMEOUT"
            ? "FAILED"
            : "CANCELLED"
          : "FAILED";
      await this.finishFailure(
        job.id,
        attempt.id,
        job.errorCode === "RENDER_TIMEOUT"
          ? job.errorCode
          : (workerStatus.error?.code ?? "WORKER_RENDER_FAILED"),
        job.errorMessage ??
          workerStatus.error?.message ??
          "The worker failed to render this job",
        state,
      );
      return;
    }
    if (job.cancelRequested) {
      await this.cancelWorkerAttempt(attempt.id);
      return;
    }
    await this.syncProgress(job, attempt.id, workerStatus);
  }

  private async getWorkerStatus(
    attemptId: string,
  ): Promise<WorkerStatus | null | "unavailable"> {
    try {
      const response = await fetch(
        `${this.workerOrigin}/internal/render/${attemptId}`,
        {
          headers: { Authorization: `Bearer ${this.token}` },
          signal: AbortSignal.timeout(3_000),
        },
      );
      if (response.status === 404) return null;
      if (!response.ok) return "unavailable";
      return (await response.json()) as WorkerStatus;
    } catch {
      return "unavailable";
    }
  }

  private async submitAttempt(
    job: JobWithRelations,
    attemptId: string,
  ): Promise<void> {
    const attempt = job.attempts[0];
    if (!attempt) return;
    if (!attempt.submittedAt) {
      await this.database.renderAttempt.updateMany({
        where: { id: attemptId, submittedAt: null },
        data: { submittedAt: new Date() },
      });
    }
    const body = {
      manifest: parseJson(job.manifestSnapshot, "manifest"),
      resolvedAssets: parseJson(job.resolvedAssetsSnapshot, "resolved assets"),
      profile: job.profile,
    };
    let response: Response;
    try {
      response = await fetch(`${this.workerOrigin}/internal/render`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": attemptId,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      return;
    }
    let payload:
      | WorkerStatus
      | { detail?: { code?: string; message?: string } };
    try {
      payload = (await response.json()) as typeof payload;
    } catch {
      return;
    }
    if (response.ok && "jobId" in payload) {
      await this.syncProgress(job, attemptId, payload as WorkerStatus);
      return;
    }
    const detail = "detail" in payload ? payload.detail : undefined;
    if (response.status === 409 && detail?.code === "RENDER_BUSY") return;
    if (response.status >= 500) return;
    await this.finishFailure(
      job.id,
      attemptId,
      detail?.code ?? "WORKER_REJECTED_RENDER",
      detail?.message ?? `Worker rejected render request (${response.status})`,
    );
  }

  private async cancelWorkerAttempt(attemptId: string): Promise<void> {
    try {
      await fetch(`${this.workerOrigin}/internal/render/${attemptId}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(3_000),
      });
    } catch {
      // The next queue cycle retries; local DB remains the source of truth.
    }
  }

  private async syncProgress(
    job: JobWithRelations,
    attemptId: string,
    worker: WorkerStatus,
  ): Promise<void> {
    if (TERMINAL.includes(worker.status)) return;
    const currentAttempt = job.attempts[0];
    if (!currentAttempt) return;
    const nextProgress = Math.max(currentAttempt.progress, worker.progress);
    const nextStatus = ACTIVE.includes(worker.status)
      ? worker.status
      : "PREPARING";
    const changed =
      nextProgress !== job.progress ||
      nextStatus !== job.status ||
      worker.sequence > currentAttempt.sequence;
    if (!changed) return;
    const result = await this.database.$transaction(async (transaction) => {
      await transaction.renderAttempt.update({
        where: { id: attemptId },
        data: {
          status: nextStatus,
          progress: nextProgress,
          sequence: Math.max(currentAttempt.sequence, worker.sequence),
        },
      });
      return transaction.renderJob.update({
        where: { id: job.id },
        data: {
          status: nextStatus,
          progress: nextProgress,
          sequence: { increment: 1 },
        },
        include: { attempts: { orderBy: { number: "asc" } }, export: true },
      });
    });
    const hydrated = result as JobWithRelations;
    if (nextProgress !== job.progress) this.emitProgress(hydrated);
    if (nextStatus !== job.status) this.emitStatus(hydrated);
  }

  private async finishSuccess(
    job: JobWithRelations,
    attemptId: string,
    worker: WorkerStatus,
  ): Promise<void> {
    const expected = `exports/${attemptId}.mp4`;
    if (worker.output !== expected)
      throw new QueueFailure(
        "EXPORT_PATH_INVALID",
        "Worker output path did not match its attempt ID",
      );
    const file = containedPath(this.root, expected);
    let actual: string;
    try {
      actual = await realpath(file);
    } catch {
      throw new QueueFailure(
        "EXPORT_FILE_MISSING",
        "Worker reported completion without an output file",
      );
    }
    const rel = relative(resolve(this.root), actual);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      throw new QueueFailure(
        "EXPORT_PATH_INVALID",
        "Worker output escaped local storage",
      );
    const details = await stat(actual);
    if (!details.isFile() || details.size <= 0)
      throw new QueueFailure(
        "EXPORT_FILE_INVALID",
        "Rendered output is empty or is not a file",
      );
    const probe = await this.probeOutput(actual, job);
    const checksum = await this.checksum(actual);
    const currentAttempt = job.attempts[0];
    if (!currentAttempt)
      throw new QueueFailure(
        "QUEUE_ATTEMPT_MISSING",
        "Completed render has no attempt record",
      );
    const result = await this.database.$transaction(async (transaction) => {
      const existing = await transaction.export.findUnique({
        where: { renderJobId: job.id },
      });
      if (existing)
        return transaction.renderJob.findUniqueOrThrow({
          where: { id: job.id },
          include: { attempts: { orderBy: { number: "asc" } }, export: true },
        });
      await transaction.export.create({
        data: {
          renderJobId: job.id,
          attemptId,
          relativePath: expected,
          checksum,
          sizeBytes: details.size,
          metadata: JSON.stringify(probe),
        },
      });
      await transaction.renderAttempt.update({
        where: { id: attemptId },
        data: {
          status: "COMPLETED",
          progress: 1,
          sequence: Math.max(currentAttempt.sequence + 1, worker.sequence),
          finishedAt: new Date(),
          errorCode: null,
          errorMessage: null,
        },
      });
      await transaction.renderJobAsset.deleteMany({
        where: { renderJobId: job.id },
      });
      return transaction.renderJob.update({
        where: { id: job.id },
        data: {
          status: "COMPLETED",
          progress: 1,
          workerSlot: null,
          cancelRequested: false,
          completedAt: new Date(),
          errorCode: null,
          errorMessage: null,
          sequence: { increment: 1 },
        },
        include: { attempts: { orderBy: { number: "asc" } }, export: true },
      });
    });
    this.emitStatus(result as JobWithRelations);
  }

  private async probeOutput(
    path: string,
    job: JobWithRelations,
  ): Promise<Record<string, unknown>> {
    let data: {
      streams?: Array<Record<string, unknown>>;
      format?: Record<string, unknown>;
    };
    try {
      const result = await execFileAsync(
        "ffprobe",
        ["-v", "error", "-show_streams", "-show_format", "-of", "json", path],
        { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 },
      );
      data = JSON.parse(result.stdout) as typeof data;
    } catch {
      throw new QueueFailure(
        "EXPORT_PROBE_FAILED",
        "Rendered output could not be probed",
      );
    }
    const video = data.streams?.find((stream) => stream.codec_type === "video");
    const manifest = parseJson<{
      composition: {
        width: number;
        height: number;
        fps: number;
        durationFrames: number;
      };
      tracks: Array<{ type?: string }>;
    }>(job.manifestSnapshot, "manifest");
    const width = job.profile === "preview" ? 360 : 1080;
    const height = job.profile === "preview" ? 640 : 1920;
    const duration = Number(data.format?.duration ?? NaN);
    const expectedDuration =
      manifest.composition.durationFrames / manifest.composition.fps;
    if (
      !video ||
      video.codec_name !== "h264" ||
      video.pix_fmt !== "yuv420p" ||
      video.width !== width ||
      video.height !== height ||
      !Number.isFinite(duration) ||
      Math.abs(duration - expectedDuration) >
        1 / manifest.composition.fps + 0.01
    ) {
      throw new QueueFailure(
        "EXPORT_INVALID",
        "Rendered output does not match its requested profile",
      );
    }
    const hasAudio = manifest.tracks.some((track) => track.type === "audio");
    const audio = data.streams?.find((stream) => stream.codec_type === "audio");
    if (hasAudio ? audio?.codec_name !== "aac" : Boolean(audio)) {
      throw new QueueFailure(
        "EXPORT_INVALID",
        "Rendered audio streams do not match the snapshot",
      );
    }
    return {
      videoCodec: video.codec_name,
      pixelFormat: video.pix_fmt,
      width,
      height,
      fps: manifest.composition.fps,
      durationSeconds: duration,
      audioCodec: audio?.codec_name ?? null,
    };
  }

  private async checksum(path: string): Promise<string> {
    return await new Promise((resolveHash, reject) => {
      const hash = createHash("sha256");
      const stream = createReadStream(path);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("error", reject);
      stream.on("end", () => resolveHash(hash.digest("hex")));
    });
  }

  private async finishFailure(
    jobId: string,
    attemptId: string | null,
    code?: string,
    message?: string,
    state: "FAILED" | "CANCELLED" = "FAILED",
  ): Promise<void> {
    const result = await this.database.$transaction(async (transaction) => {
      const current = await transaction.renderJob.findUnique({
        where: { id: jobId },
      });
      if (!current || TERMINAL.includes(current.status as RenderJobState))
        return null;
      if (attemptId) {
        const attempt = await transaction.renderAttempt.findUnique({
          where: { id: attemptId },
        });
        if (attempt) {
          await transaction.renderAttempt.update({
            where: { id: attemptId },
            data: {
              status: state,
              finishedAt: new Date(),
              sequence: { increment: 1 },
              errorCode: code ?? null,
              errorMessage: message ?? null,
            },
          });
        }
      }
      if (state === "CANCELLED")
        await transaction.renderJobAsset.deleteMany({
          where: { renderJobId: jobId },
        });
      return transaction.renderJob.update({
        where: { id: jobId },
        data: {
          status: state,
          workerSlot: null,
          cancelRequested: state === "CANCELLED",
          completedAt: new Date(),
          errorCode: code ?? null,
          errorMessage: message?.slice(0, 1000) ?? null,
          sequence: { increment: 1 },
        },
        include: { attempts: { orderBy: { number: "asc" } }, export: true },
      });
    });
    if (result) this.emitStatus(result as JobWithRelations);
  }

  private parseId(value: string): string {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    )
      throw new BadRequestException({
        code: "INVALID_RENDER_JOB_ID",
        message: "Render job ID must be a UUID",
      });
    return value.toLowerCase();
  }

  private serialize(job: JobWithRelations) {
    return {
      id: job.id,
      projectVersionId: job.projectVersionId,
      projectName: job.projectName,
      versionNumber: job.versionNumber,
      profile: job.profile,
      status: job.status,
      progress: job.progress,
      sequence: job.sequence,
      attemptCount: job.attemptCount,
      cancelRequested: job.cancelRequested,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
      startedAt: job.startedAt?.toISOString() ?? null,
      completedAt: job.completedAt?.toISOString() ?? null,
      error: job.errorCode
        ? { code: job.errorCode, message: job.errorMessage }
        : null,
      attempts: job.attempts.map((attempt) => ({
        id: attempt.id,
        number: attempt.number,
        status: attempt.status,
        progress: attempt.progress,
        sequence: attempt.sequence,
        startedAt: attempt.startedAt.toISOString(),
        finishedAt: attempt.finishedAt?.toISOString() ?? null,
        error: attempt.errorCode
          ? { code: attempt.errorCode, message: attempt.errorMessage }
          : null,
      })),
      export: job.export
        ? {
            id: job.export.id,
            checksum: job.export.checksum,
            sizeBytes: job.export.sizeBytes,
            createdAt: job.export.createdAt.toISOString(),
            downloadUrl: `/api/v1/render-jobs/${job.id}/export`,
            metadata: parseJson(job.export.metadata, "export metadata"),
          }
        : null,
    };
  }

  private emitStatus(job: JobWithRelations): void {
    this.events.emitStatus(this.event(job));
  }

  private emitProgress(job: JobWithRelations): void {
    this.events.emitProgress(this.event(job));
  }

  private event(job: JobWithRelations) {
    const latest = [...job.attempts].sort((a, b) => b.number - a.number)[0];
    return {
      jobId: job.id,
      attempt: latest?.number ?? job.attemptCount,
      sequence: job.sequence,
      progress: job.progress,
      status: job.status,
    };
  }
}

class QueueFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
