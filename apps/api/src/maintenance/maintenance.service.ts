import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  stat,
  statfs,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { AssetsService } from "../assets/assets.service";
import { DatabaseService } from "../database.service";
import { RenderQueueService } from "../render-queue/render-queue.service";
import { maintenanceLockActive, setMaintenanceLock } from "./maintenance-lock";

const execFileAsync = promisify(execFile);
const MAX_ARCHIVE_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 16 * 1024 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 100_000;
const MIN_FREE_BYTES = 128 * 1024 * 1024;
const BACKED_UP_DIRECTORIES = ["assets", "fonts", "voices"] as const;
const EXPECTED_TABLES = [
  "Project",
  "ProjectVersion",
  "Asset",
  "AssetUsage",
  "RenderJob",
  "RenderAttempt",
  "RenderJobAsset",
  "Export",
  "Template",
  "BrandProfile",
  "ContentIdea",
  "ReelBatch",
  "BatchItem",
  "CalendarEntry",
  "AnalyticsRecord",
];

function sqlitePath(url: string): string {
  if (!url.startsWith("file:"))
    throw new Error("DATABASE_URL must use a local SQLite file");
  const fileValue = url.slice("file:".length).split("?")[0] ?? "";
  const decoded = decodeURIComponent(fileValue);
  if (decoded.startsWith("///")) return fileURLToPath(`file:${decoded}`);
  if (isAbsolute(decoded)) return resolve(decoded);
  return resolve(__dirname, "../../prisma", decoded);
}

function containedMember(name: string): boolean {
  if (
    !name ||
    name.startsWith("/") ||
    name.startsWith("\\") ||
    name.includes("\\") ||
    name.includes(":") ||
    /[\u0000-\u001f]/.test(name)
  )
    return false;
  const normalized = name.endsWith("/") ? name.slice(0, -1) : name;
  const parts = normalized.split("/");
  const root = parts[0];
  return (
    parts.every((part) => part !== "" && part !== "." && part !== "..") &&
    root !== undefined &&
    ["database", ...BACKED_UP_DIRECTORIES].includes(root) &&
    (root !== "database" ||
      parts.length === 1 ||
      parts.join("/") === "database/reelforge.db")
  );
}

async function validateTree(
  root: string,
): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink())
        throw new Error("Storage contains a symbolic link");
      if (info.isDirectory()) await visit(path);
      else if (info.isFile()) {
        files += 1;
        bytes += info.size;
        if (files > MAX_ARCHIVE_ENTRIES || bytes > MAX_UNPACKED_BYTES)
          throw new Error("Local data exceeds the safe backup size limit");
      } else {
        throw new Error("Storage contains a non-regular file");
      }
    }
  }
  await visit(root);
  return { files, bytes };
}

@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);
  private readonly root: string;
  private readonly databaseFile: string;
  private readonly workerOrigin: string;
  private readonly token: string;
  private busy = false;

  constructor(
    private readonly database: DatabaseService,
    private readonly assets: AssetsService,
    private readonly queue: RenderQueueService,
    config: ConfigService,
  ) {
    this.root = config.getOrThrow<string>("STORAGE_ROOT");
    if (!isAbsolute(this.root))
      throw new Error("STORAGE_ROOT must be absolute");
    this.databaseFile = sqlitePath(config.getOrThrow<string>("DATABASE_URL"));
    const host = config.get<string>("WORKER_HOST", "127.0.0.1");
    const port = Number(config.get<string | number>("WORKER_PORT", 8001));
    if (!new Set(["127.0.0.1", "localhost"]).has(host))
      throw new Error("WORKER_HOST must bind to loopback");
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      throw new Error("WORKER_PORT is invalid");
    this.workerOrigin = `http://${host}:${port}`;
    this.token = config.get<string>("INTERNAL_API_TOKEN", "");
  }

  async diagnostics(): Promise<Record<string, unknown>> {
    const [filesystem, jobs, assets, worker, proxyCache] = await Promise.all([
      this.storageSummary(),
      this.database.renderJob.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      this.database.asset.count(),
      this.workerDiagnostics(),
      this.proxySummary(),
    ]);
    let databaseBytes = 0;
    try {
      databaseBytes = (await stat(this.databaseFile)).size;
    } catch {
      // Health endpoint reports the database connection state separately.
    }
    return {
      appVersion: process.env.npm_package_version ?? "0.1.0",
      nodeVersion: process.version,
      platform: process.platform,
      storage: filesystem,
      database: { connected: true, fileBytes: databaseBytes },
      queue: Object.fromEntries(
        jobs.map((item) => [item.status, item._count._all]),
      ),
      assetCount: assets,
      proxyCache,
      worker,
      maintenanceInProgress: maintenanceLockActive(),
      limits: {
        concurrentRenders: 1,
        uploadBytes: 512 * 1024 * 1024,
        encoderThreads: 2,
        archiveUploadBytes: MAX_ARCHIVE_BYTES,
      },
    };
  }

  async createBackup(): Promise<{ path: string; name: string; bytes: number }> {
    const finish = await this.enterMaintenance();
    const id = randomUUID();
    const staging = resolve(this.root, "temp", `backup-${id}`);
    const archive = resolve(this.root, "temp", `reelforge-backup-${id}.tar.gz`);
    try {
      await mkdir(resolve(staging, "database"), { recursive: true });
      await this.database.$executeRawUnsafe(
        `VACUUM INTO '${resolve(staging, "database", "reelforge.db").replace(/'/g, "''")}'`,
      );
      for (const name of BACKED_UP_DIRECTORIES) {
        const source = resolve(this.root, name);
        const destination = resolve(staging, name);
        await mkdir(destination, { recursive: true });
        if (existsSync(source)) {
          const { bytes } = await validateTree(source);
          if (bytes > MAX_UNPACKED_BYTES)
            throw new Error("Local data exceeds the safe backup size limit");
          await cp(source, destination, {
            recursive: true,
            dereference: false,
          });
        }
      }
      await validateTree(staging);
      const tar = await this.tarExecutable();
      await execFileAsync(
        tar,
        [
          "-czf",
          archive,
          "-C",
          staging,
          "database",
          "assets",
          "fonts",
          "voices",
        ],
        {
          windowsHide: true,
          timeout: 15 * 60 * 1000,
          maxBuffer: 2 * 1024 * 1024,
        },
      );
      const bytes = (await stat(archive)).size;
      this.logger.log(
        JSON.stringify({
          event: "backup.created",
          bytes,
          databaseIncluded: true,
        }),
      );
      return { path: archive, name: basename(archive), bytes };
    } catch (error) {
      await rm(archive, { force: true });
      throw error;
    } finally {
      await rm(staging, { recursive: true, force: true });
      await finish();
    }
  }

  async restoreBackup(request: IncomingMessage): Promise<{ restored: true }> {
    const finish = await this.enterMaintenance();
    const id = randomUUID();
    const work = resolve(this.root, "temp", `restore-${id}`);
    const archive = resolve(this.root, "temp", `restore-${id}.tar.gz`);
    try {
      await mkdir(work, { recursive: true });
      await this.receiveArchive(request, archive);
      const safe = await this.validateArchive(archive);
      const staging = resolve(work, "staging");
      const previous = resolve(work, "previous");
      await mkdir(staging, { recursive: true });
      const tar = await this.tarExecutable();
      const free = await statfs(this.root);
      if (
        Number(free.bavail) * Number(free.bsize) <
        safe.bytes + MIN_FREE_BYTES
      )
        throw new HttpException(
          {
            code: "DISK_SPACE_LOW",
            message:
              "There is not enough free space to validate this backup safely",
          },
          HttpStatus.INSUFFICIENT_STORAGE,
        );
      await execFileAsync(
        tar,
        [
          "-xzf",
          archive,
          "--no-same-owner",
          "--no-same-permissions",
          "-C",
          staging,
        ],
        {
          windowsHide: true,
          timeout: 15 * 60 * 1000,
          maxBuffer: 2 * 1024 * 1024,
        },
      );
      const extractedRoot = staging;
      const newDatabase = resolve(extractedRoot, "database", "reelforge.db");
      await this.validateDatabase(newDatabase);

      await mkdir(previous, { recursive: true });
      const dbDirectory = dirname(this.databaseFile);
      await mkdir(dbDirectory, { recursive: true });
      const newDataPaths: Array<{
        name: string;
        source: string;
        target: string;
      }> = [];
      for (const name of BACKED_UP_DIRECTORIES) {
        const source = resolve(extractedRoot, name);
        const target = resolve(this.root, name);
        await mkdir(source, { recursive: true });
        newDataPaths.push({ name, source, target });
      }
      const dbTarget = resolve(this.databaseFile);
      const dbBackup = resolve(previous, "database", "reelforge.db");
      await mkdir(resolve(previous, "database"), { recursive: true });
      const previousPaths: Array<{ target: string; prior: string | null }> = [];
      let disconnected = false;
      try {
        await this.database.$disconnect();
        disconnected = true;
        for (const item of newDataPaths) {
          const old = resolve(previous, item.name);
          if (existsSync(item.target)) {
            await rename(item.target, old);
            previousPaths.push({ target: item.target, prior: old });
          } else previousPaths.push({ target: item.target, prior: null });
          await rename(item.source, item.target);
        }
        for (const suffix of ["-wal", "-shm"]) {
          const sidecar = `${dbTarget}${suffix}`;
          if (existsSync(sidecar)) {
            const oldSidecar = resolve(
              previous,
              "database",
              `reelforge.db${suffix}`,
            );
            await rename(sidecar, oldSidecar);
            previousPaths.push({ target: sidecar, prior: oldSidecar });
          }
        }
        if (existsSync(dbTarget)) {
          await rename(dbTarget, dbBackup);
          previousPaths.push({ target: dbTarget, prior: dbBackup });
        } else previousPaths.push({ target: dbTarget, prior: null });
        await rename(newDatabase, dbTarget);
        await this.database.$connect();
        disconnected = false;
      } catch (error) {
        if (!disconnected)
          await this.database.$disconnect().catch(() => undefined);
        for (const item of [...previousPaths].reverse()) {
          await rm(item.target, { recursive: true, force: true }).catch(
            () => undefined,
          );
          if (item.prior)
            await rename(item.prior, item.target).catch(() => undefined);
        }
        if (disconnected) await this.database.$connect().catch(() => undefined);
        throw error;
      }
      this.logger.warn(
        JSON.stringify({ event: "backup.restored", restored: true }),
      );
      return { restored: true };
    } finally {
      await rm(work, { recursive: true, force: true });
      await rm(archive, { force: true });
      await finish();
    }
  }

  async cleanup(): Promise<{
    removedEntries: number;
    removedProxyFiles: number;
  }> {
    const finish = await this.enterMaintenance();
    try {
      const tempRoot = resolve(this.root, "temp");
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      let removedEntries = 0;
      for (const item of await readdir(tempRoot, { withFileTypes: true })) {
        const path = resolve(tempRoot, item.name);
        if ((await stat(path)).mtimeMs >= cutoff) continue;
        if (
          item.isDirectory() &&
          /^(backup|restore)-[0-9a-f-]{36}$/.test(item.name)
        ) {
          await rm(path, { recursive: true, force: true });
          removedEntries += 1;
          continue;
        }
        if (
          !item.isFile() ||
          (!/^(asset|thumbnail|proxy)-.+\.(part|jpg|mp4)$/.test(item.name) &&
            !/^(reelforge-backup|restore)-[0-9a-f-]{36}\.tar\.gz$/.test(
              item.name,
            ))
        )
          continue;
        await rm(path, { force: true });
        removedEntries += 1;
      }
      const derived = await this.assets.cleanupDerivedFiles();
      const workerResponse = await fetch(
        `${this.workerOrigin}/internal/maintenance/cleanup`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${this.token}` },
          signal: AbortSignal.timeout(5_000),
        },
      ).catch(() => undefined);
      let workerRemoved = 0;
      if (workerResponse?.ok) {
        const result = (await workerResponse.json()) as {
          removedEntries?: number;
        };
        workerRemoved = result.removedEntries ?? 0;
      }
      return {
        removedEntries: removedEntries + workerRemoved,
        removedProxyFiles: derived.removedProxyFiles,
      };
    } finally {
      await finish();
    }
  }

  async disposeBackup(path: string): Promise<void> {
    const allowed = resolve(this.root, "temp");
    const rel = relative(allowed, path);
    if (rel.startsWith("..") || isAbsolute(rel)) return;
    await rm(path, { force: true });
  }

  private async enterMaintenance(): Promise<() => Promise<void>> {
    if (this.busy)
      throw new ConflictException({
        code: "MAINTENANCE_BUSY",
        message: "Another maintenance operation is already running",
      });
    this.busy = true;
    setMaintenanceLock(true);
    let resume: (() => void) | undefined;
    try {
      resume = await this.queue.pauseForMaintenance();
      const active = await this.database.renderJob.count({
        where: { status: { in: ["PREPARING", "RENDERING", "VALIDATING"] } },
      });
      if (active)
        throw new ConflictException({
          code: "RENDER_ACTIVE",
          message:
            "Wait for the active render to finish before backup or restore",
        });
      return async () => {
        resume?.();
        setMaintenanceLock(false);
        this.busy = false;
      };
    } catch (error) {
      resume?.();
      setMaintenanceLock(false);
      this.busy = false;
      throw error;
    }
  }

  private async receiveArchive(
    request: IncomingMessage,
    destination: string,
  ): Promise<void> {
    const length = Number(request.headers["content-length"] ?? 0);
    if (length > MAX_ARCHIVE_BYTES)
      throw new HttpException(
        {
          code: "BACKUP_TOO_LARGE",
          message: "Backup archive exceeds the 4 GiB limit",
        },
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    const file = await open(destination, "wx");
    let written = 0;
    try {
      for await (const chunk of request) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        written += bytes.length;
        if (written > MAX_ARCHIVE_BYTES)
          throw new HttpException(
            {
              code: "BACKUP_TOO_LARGE",
              message: "Backup archive exceeds the 4 GiB limit",
            },
            HttpStatus.PAYLOAD_TOO_LARGE,
          );
        await file.writeFile(bytes);
      }
      await file.sync();
    } catch (error) {
      await file.close();
      await rm(destination, { force: true });
      if ((error as NodeJS.ErrnoException).code === "ENOSPC")
        throw new HttpException(
          {
            code: "DISK_SPACE_LOW",
            message: "Not enough free space to receive the backup",
          },
          HttpStatus.INSUFFICIENT_STORAGE,
        );
      throw error;
    }
    await file.close();
    if (!written) throw new HttpException("Backup archive is empty", 400);
  }

  private async validateArchive(
    archive: string,
  ): Promise<{ bytes: number; entries: number }> {
    const tar = await this.tarExecutable();
    let listing: string;
    let verbose: string;
    try {
      [listing, verbose] = await Promise.all([
        execFileAsync(tar, ["-tzf", archive], {
          windowsHide: true,
          timeout: 30_000,
          maxBuffer: 20 * 1024 * 1024,
        }).then((result) => result.stdout),
        execFileAsync(tar, ["-tvzf", archive], {
          windowsHide: true,
          timeout: 30_000,
          maxBuffer: 20 * 1024 * 1024,
        }).then((result) => result.stdout),
      ]);
    } catch {
      throw new HttpException(
        {
          code: "BACKUP_ARCHIVE_INVALID",
          message: "Backup archive could not be read as gzip tar",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const names = listing.split(/\r?\n/).filter(Boolean);
    const modes = verbose.split(/\r?\n/).filter(Boolean);
    if (
      !names.length ||
      names.length > MAX_ARCHIVE_ENTRIES ||
      modes.length !== names.length ||
      names.some((name) => !containedMember(name))
    )
      throw new HttpException(
        {
          code: "BACKUP_ARCHIVE_UNSAFE",
          message: "Backup contains an unsafe path or too many files",
        },
        HttpStatus.BAD_REQUEST,
      );
    const normalizedNames = names.map((name) =>
      name.endsWith("/") ? name.slice(0, -1) : name,
    );
    if (
      new Set(normalizedNames).size !== normalizedNames.length ||
      !["assets", "fonts", "voices"].every((name) =>
        normalizedNames.some(
          (member) => member === name || member.startsWith(`${name}/`),
        ),
      )
    )
      throw new HttpException(
        {
          code: "BACKUP_ARCHIVE_INCOMPLETE",
          message:
            "Backup is missing a required media directory or has duplicate paths",
        },
        HttpStatus.BAD_REQUEST,
      );
    let bytes = 0;
    for (let index = 0; index < modes.length; index += 1) {
      const line = modes[index];
      if (line === undefined)
        throw new Error("Archive listing changed while validating");
      const type = line[0] ?? "";
      const fields = line.trim().split(/\s+/);
      const size = Number(fields[2]);
      if (
        !new Set(["-", "d"]).has(type) ||
        !Number.isSafeInteger(size) ||
        size < 0
      )
        throw new HttpException(
          {
            code: "BACKUP_ARCHIVE_UNSAFE",
            message: "Backup contains a link or special file",
          },
          HttpStatus.BAD_REQUEST,
        );
      bytes += size;
      if (bytes > MAX_UNPACKED_BYTES)
        throw new HttpException(
          {
            code: "BACKUP_TOO_LARGE",
            message: "Unpacked backup exceeds the 16 GiB limit",
          },
          HttpStatus.PAYLOAD_TOO_LARGE,
        );
    }
    if (!names.includes("database/reelforge.db"))
      throw new HttpException(
        {
          code: "BACKUP_DATABASE_MISSING",
          message: "Backup does not contain its SQLite database",
        },
        HttpStatus.BAD_REQUEST,
      );
    return { bytes, entries: names.length };
  }

  private async validateDatabase(path: string): Promise<void> {
    if (!existsSync(path))
      throw new HttpException(
        {
          code: "BACKUP_DATABASE_MISSING",
          message: "Backup database file is missing",
        },
        HttpStatus.BAD_REQUEST,
      );
    const header = Buffer.alloc(16);
    const handle = await open(path, "r");
    try {
      await handle.read(header, 0, header.length, 0);
    } finally {
      await handle.close();
    }
    if (header.toString("binary") !== "SQLite format 3\0")
      throw new HttpException(
        {
          code: "BACKUP_DATABASE_INVALID",
          message: "Backup is not a SQLite database",
        },
        HttpStatus.BAD_REQUEST,
      );
    const client = new PrismaClient({
      datasources: { db: { url: `file:${path.replace(/\\/g, "/")}` } },
    });
    try {
      await client.$connect();
      const check =
        await client.$queryRawUnsafe<Array<{ quick_check: string }>>(
          "PRAGMA quick_check",
        );
      if (check[0]?.quick_check !== "ok")
        throw new Error("SQLite integrity check failed");
      const tables = await client.$queryRawUnsafe<Array<{ name: string }>>(
        "SELECT name FROM sqlite_master WHERE type='table'",
      );
      const tableNames = new Set(tables.map((item) => item.name));
      if (EXPECTED_TABLES.some((table) => !tableNames.has(table)))
        throw new Error("Backup database is missing required ReelForge tables");
      const migrations = await client.$queryRawUnsafe<
        Array<{ migration_name: string }>
      >(
        "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
      );
      const migrationsDirectory = resolve(__dirname, "../../prisma/migrations");
      const expectedMigrations = (
        await readdir(migrationsDirectory, {
          withFileTypes: true,
        })
      )
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
      const appliedMigrations = new Set(
        migrations.map((migration) => migration.migration_name),
      );
      if (
        !expectedMigrations.length ||
        expectedMigrations.some((name) => !appliedMigrations.has(name))
      )
        throw new Error(
          "Backup database is missing a current schema migration",
        );
    } catch {
      throw new HttpException(
        {
          code: "BACKUP_DATABASE_INVALID",
          message: "Backup database failed integrity or schema checks",
        },
        HttpStatus.BAD_REQUEST,
      );
    } finally {
      await client.$disconnect();
    }
  }

  private async storageSummary(): Promise<Record<string, number>> {
    const info = await statfs(this.root);
    return {
      totalBytes: Number(info.blocks) * Number(info.bsize),
      freeBytes: Number(info.bavail) * Number(info.bsize),
    };
  }

  private async proxySummary(): Promise<{ fileCount: number; bytes: number }> {
    const directory = resolve(this.root, "cache", "proxies");
    await mkdir(directory, { recursive: true });
    let fileCount = 0;
    let bytes = 0;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.mp4$/.test(entry.name)) continue;
      const info = await stat(resolve(directory, entry.name));
      fileCount += 1;
      bytes += info.size;
    }
    return { fileCount, bytes };
  }

  private async workerDiagnostics(): Promise<Record<string, unknown>> {
    if (this.token.length < 32)
      return {
        available: false,
        reason: "Internal worker token is not configured",
      };
    try {
      const response = await fetch(
        `${this.workerOrigin}/internal/diagnostics`,
        {
          headers: { Authorization: `Bearer ${this.token}` },
          signal: AbortSignal.timeout(20_000),
        },
      );
      if (!response.ok)
        return {
          available: false,
          reason: "Worker diagnostics are unavailable",
        };
      return {
        available: true,
        ...((await response.json()) as Record<string, unknown>),
      };
    } catch {
      return {
        available: false,
        reason: "Worker is not reachable on loopback",
      };
    }
  }

  private async tarExecutable(): Promise<string> {
    const result = await execFileAsync(
      process.platform === "win32" ? "where.exe" : "which",
      ["tar"],
      {
        windowsHide: true,
        timeout: 3_000,
        maxBuffer: 16 * 1024,
      },
    ).catch(() => undefined);
    const path = result?.stdout.split(/\r?\n/).find(Boolean);
    if (!path)
      throw new ServiceUnavailableException({
        code: "ARCHIVE_TOOL_MISSING",
        message:
          "The system tar utility is required for local backup and restore",
      });
    return path;
  }
}
