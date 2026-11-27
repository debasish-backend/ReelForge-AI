import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, realpath, rename, rm } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { IncomingMessage } from "node:http";
import { DatabaseService } from "../database.service";
import {
  ASSET_EXTENSIONS,
  ASSET_LIMITS,
  AssetKind,
  assetIdSchema,
  assetKindSchema,
  assetUpdateSchema,
} from "./asset.schemas";

const execFileAsync = promisify(execFile);
const MAX_PROBE_OUTPUT = 2 * 1024 * 1024;
const THUMBNAIL_DIR = "assets/thumbnails";

function badUpload(code: string, message: string, status = 415): Error {
  const body = { code, message };
  if (status === 400) return new BadRequestException(body);
  if (status === 413) return new PayloadTooLargeException(body);
  return new UnsupportedMediaTypeException(body);
}

function mimeFor(kind: AssetKind, extension: string): string {
  const values: Record<AssetKind, Record<string, string>> = {
    video: {
      ".mp4": "video/mp4",
      ".mov": "video/quicktime",
      ".m4v": "video/mp4",
      ".webm": "video/webm",
      ".mkv": "video/x-matroska",
    },
    image: {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
    },
    audio: {
      ".mp3": "audio/mpeg",
      ".wav": "audio/wav",
      ".m4a": "audio/mp4",
      ".aac": "audio/aac",
      ".ogg": "audio/ogg",
      ".flac": "audio/flac",
    },
    font: { ".ttf": "font/ttf", ".otf": "font/otf" },
  };
  const mimeType = values[kind][extension];
  if (!mimeType)
    throw badUpload(
      "UNSUPPORTED_EXTENSION",
      "Asset extension is not supported",
    );
  return mimeType;
}

function normalizeOriginalName(value: string): {
  name: string;
  extension: string;
} {
  if (typeof value !== "string")
    throw badUpload("INVALID_FILENAME", "A filename is required", 400);
  const name = value.trim();
  if (
    !name ||
    name.length > 255 ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0") ||
    name.includes(":") ||
    /[\u0000-\u001F]/.test(name)
  ) {
    throw badUpload(
      "INVALID_FILENAME",
      "Choose a filename without directory paths",
      400,
    );
  }
  const extension = extname(name).toLowerCase();
  if (!extension || basename(name) !== name) {
    throw badUpload(
      "INVALID_FILENAME",
      "The uploaded file must have a supported extension",
      415,
    );
  }
  return { name, extension };
}

function safeMetadata(
  probe: Record<string, unknown>,
  sizeBytes: number,
  kind: AssetKind,
) {
  const format = probe.format as Record<string, unknown> | undefined;
  const streams = Array.isArray(probe.streams)
    ? (probe.streams as Array<Record<string, unknown>>)
    : [];
  return {
    kind,
    sizeBytes,
    container:
      typeof format?.format_name === "string" ? format.format_name : null,
    durationSeconds:
      typeof format?.duration === "string" &&
      Number.isFinite(Number(format.duration))
        ? Number(format.duration)
        : null,
    bitrate:
      typeof format?.bit_rate === "string" &&
      Number.isFinite(Number(format.bit_rate))
        ? Number(format.bit_rate)
        : null,
    streams: streams.slice(0, 8).map((stream) => ({
      codecType: stream.codec_type,
      codec: stream.codec_name,
      width: typeof stream.width === "number" ? stream.width : undefined,
      height: typeof stream.height === "number" ? stream.height : undefined,
      frameRate:
        typeof stream.avg_frame_rate === "string"
          ? stream.avg_frame_rate
          : undefined,
      sampleRate:
        typeof stream.sample_rate === "string" ? stream.sample_rate : undefined,
      channels:
        typeof stream.channels === "number" ? stream.channels : undefined,
    })),
  };
}

@Injectable()
export class AssetsService implements OnModuleInit {
  private readonly root: string;

  constructor(
    private readonly database: DatabaseService,
    config: ConfigService,
  ) {
    const configured = config.getOrThrow<string>("STORAGE_ROOT");
    if (!isAbsolute(configured))
      throw new Error("STORAGE_ROOT must be an absolute path");
    this.root = resolve(configured);
  }

  async onModuleInit(): Promise<void> {
    await Promise.all([
      mkdir(resolve(this.root, "assets"), { recursive: true }),
      mkdir(resolve(this.root, "assets", "thumbnails"), { recursive: true }),
      mkdir(resolve(this.root, "fonts"), { recursive: true }),
      mkdir(resolve(this.root, "temp"), { recursive: true }),
    ]);
  }

  async importStream(
    request: IncomingMessage,
    options: { kind: string; name: string; license?: string; source?: string },
  ) {
    const parsedKind = assetKindSchema.safeParse(options.kind);
    if (!parsedKind.success)
      throw badUpload(
        "INVALID_ASSET_KIND",
        "Asset kind must be video, image, audio, or font",
        400,
      );
    const kind = parsedKind.data;
    const { name, extension } = normalizeOriginalName(options.name);
    if (!ASSET_EXTENSIONS[kind].includes(extension)) {
      throw badUpload(
        "UNSUPPORTED_EXTENSION",
        `The ${kind} library does not accept ${extension || "this extension"}`,
      );
    }
    if (
      request.headers["content-type"]?.split(";")[0] !==
      "application/octet-stream"
    ) {
      throw badUpload(
        "UNSUPPORTED_UPLOAD_ENCODING",
        "Upload file bytes as application/octet-stream",
        400,
      );
    }
    const maximum = ASSET_LIMITS[kind];
    const declaredLength = Number(request.headers["content-length"] ?? 0);
    if (declaredLength > maximum)
      throw badUpload(
        "UPLOAD_TOO_LARGE",
        `File exceeds the ${Math.floor(maximum / 1024 / 1024)} MiB ${kind} limit`,
        413,
      );
    const license = this.optionalText(options.license, "license", 500);
    const source = this.optionalText(options.source, "source", 2000);
    const id = randomUUID();
    const temporary = resolve(this.root, "temp", `asset-${id}.part`);
    let sizeBytes = 0;
    const file = await open(temporary, "wx");
    try {
      for await (const incoming of request) {
        const chunk = Buffer.isBuffer(incoming)
          ? incoming
          : Buffer.from(incoming);
        sizeBytes += chunk.length;
        if (sizeBytes > maximum) {
          request.resume();
          throw badUpload(
            "UPLOAD_TOO_LARGE",
            `File exceeds the ${Math.floor(maximum / 1024 / 1024)} MiB ${kind} limit`,
            413,
          );
        }
        await file.writeFile(chunk);
      }
      await file.sync();
    } catch (error) {
      await file.close();
      await rm(temporary, { force: true });
      throw error;
    }
    await file.close();
    if (!sizeBytes) {
      await rm(temporary, { force: true });
      throw badUpload("EMPTY_UPLOAD", "The selected file is empty", 400);
    }
    try {
      const probe =
        kind === "font"
          ? await this.probeFont(temporary, extension)
          : await this.probeMedia(temporary, kind, extension);
      const checksum = await this.checksum(temporary);
      const existing = await this.database.asset.findUnique({
        where: { checksum },
      });
      if (existing) {
        await rm(temporary, { force: true });
        return { asset: this.serialize(existing), deduplicated: true };
      }
      const thumbnailTemporary =
        kind === "font"
          ? undefined
          : await this.makeThumbnail(temporary, id, kind, probe);
      const directory = kind === "font" ? "fonts" : "assets";
      const destination = resolve(this.root, directory, `${id}${extension}`);
      const thumbnailDestination = thumbnailTemporary
        ? resolve(this.root, THUMBNAIL_DIR, `${id}.jpg`)
        : null;
      const storagePath = `${directory}/${id}${extension}`;
      const thumbnailPath = thumbnailDestination
        ? `${THUMBNAIL_DIR}/${id}.jpg`
        : null;
      await rename(temporary, destination);
      if (thumbnailTemporary && thumbnailDestination) {
        await rename(thumbnailTemporary, thumbnailDestination);
      }
      try {
        const asset = await this.database.asset.create({
          data: {
            id,
            originalName: name,
            displayName: name,
            kind,
            mimeType: mimeFor(kind, extension),
            storagePath,
            thumbnailPath,
            sizeBytes,
            checksum,
            metadata: JSON.stringify(safeMetadata(probe, sizeBytes, kind)),
            source: source ?? null,
            license: license ?? null,
          },
        });
        return { asset: this.serialize(asset), deduplicated: false };
      } catch (error) {
        await rm(destination, { force: true });
        if (thumbnailDestination)
          await rm(thumbnailDestination, { force: true });
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          const duplicate = await this.database.asset.findUnique({
            where: { checksum },
          });
          if (duplicate)
            return { asset: this.serialize(duplicate), deduplicated: true };
        }
        throw error;
      }
    } catch (error) {
      await rm(temporary, { force: true });
      await rm(
        resolve(
          this.root,
          kind === "font" ? "fonts" : "assets",
          `${id}${extension}`,
        ),
        { force: true },
      );
      await rm(resolve(this.root, THUMBNAIL_DIR, `${id}.jpg`), { force: true });
      await rm(resolve(this.root, "temp", `thumbnail-${id}.jpg`), {
        force: true,
      });
      throw error;
    }
  }

  async list(options: {
    page: number;
    pageSize: number;
    kind?: AssetKind;
    search?: string;
  }) {
    const where: Prisma.AssetWhereInput = {
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.search
        ? {
            OR: [
              { displayName: { contains: options.search } },
              { originalName: { contains: options.search } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.database.$transaction([
      this.database.asset.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      this.database.asset.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.serialize(row)),
      total,
      page: options.page,
      pageSize: options.pageSize,
    };
  }

  async get(assetIdValue: string) {
    const assetId = this.parseId(assetIdValue);
    const asset = await this.database.asset.findUnique({
      where: { id: assetId },
    });
    if (!asset)
      throw new NotFoundException({
        code: "ASSET_NOT_FOUND",
        message: "Asset was not found",
      });
    return this.serialize(asset);
  }

  async update(assetIdValue: string, value: unknown) {
    const assetId = this.parseId(assetIdValue);
    const parsed = assetUpdateSchema.safeParse(value);
    if (!parsed.success)
      throw new BadRequestException({
        code: "INVALID_ASSET_UPDATE",
        message: "Asset update must include a valid name, license, or source",
        details: parsed.error.issues,
      });
    try {
      const asset = await this.database.asset.update({
        where: { id: assetId },
        data: parsed.data,
      });
      return this.serialize(asset);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025"
      )
        throw new NotFoundException({
          code: "ASSET_NOT_FOUND",
          message: "Asset was not found",
        });
      throw error;
    }
  }

  async resolveContent(assetIdValue: string, thumbnail = false) {
    const assetId = this.parseId(assetIdValue);
    const asset = await this.database.asset.findUnique({
      where: { id: assetId },
    });
    if (!asset)
      throw new NotFoundException({
        code: "ASSET_NOT_FOUND",
        message: "Asset was not found",
      });
    const relativePath = thumbnail ? asset.thumbnailPath : asset.storagePath;
    if (!relativePath)
      throw new NotFoundException({
        code: "THUMBNAIL_NOT_FOUND",
        message: "Asset has no thumbnail",
      });
    return { asset, path: await this.resolveContained(relativePath) };
  }

  async remove(assetIdValue: string) {
    const assetId = this.parseId(assetIdValue);
    const asset = await this.database.asset.findUnique({
      where: { id: assetId },
    });
    if (!asset)
      throw new NotFoundException({
        code: "ASSET_NOT_FOUND",
        message: "Asset was not found",
      });
    const [usages, renderUsages, brandUsages] = await Promise.all([
      this.database.assetUsage.count({ where: { assetId } }),
      this.database.renderJobAsset.count({ where: { assetId } }),
      this.database.brandProfile.count({ where: { fontAssetId: assetId } }),
    ]);
    if (usages || renderUsages || brandUsages) {
      throw new ConflictException({
        code: "ASSET_IN_USE",
        message:
          "Asset is referenced by a project version, retryable render job or brand profile",
        details: {
          versionReferences: usages,
          renderJobReferences: renderUsages,
          brandProfileReferences: brandUsages,
        },
      });
    }
    const paths = [asset.storagePath, asset.thumbnailPath].filter(
      (path): path is string => Boolean(path),
    );
    const tombstones: Array<{ original: string; staged: string }> = [];
    try {
      for (const storedPath of paths) {
        const original = await this.resolveContained(storedPath);
        const staged = resolve(
          this.root,
          "temp",
          `delete-${assetId}-${tombstones.length}.part`,
        );
        await rename(original, staged);
        tombstones.push({ original, staged });
      }
      await this.database.$transaction(async (transaction) => {
        await transaction.asset.delete({ where: { id: assetId } });
      });
    } catch (error) {
      for (const item of tombstones.reverse()) {
        await mkdir(dirname(item.original), { recursive: true });
        await rename(item.staged, item.original).catch(() => undefined);
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2003"
      ) {
        throw new ConflictException({
          code: "ASSET_IN_USE",
          message:
            "Asset became referenced by a project version, render job or brand profile",
        });
      }
      throw error;
    }
    await Promise.all(
      tombstones.map((item) => rm(item.staged, { force: true })),
    );
    return { deleted: true, id: assetId };
  }

  private async probeMedia(
    path: string,
    kind: Exclude<AssetKind, "font">,
    extension: string,
  ): Promise<Record<string, unknown>> {
    let result: Record<string, unknown>;
    try {
      const { stdout } = await execFileAsync(
        "ffprobe",
        ["-v", "error", "-show_streams", "-show_format", "-of", "json", path],
        {
          windowsHide: true,
          timeout: 20_000,
          maxBuffer: MAX_PROBE_OUTPUT,
          encoding: "utf8",
        },
      );
      result = JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      throw badUpload(
        "MEDIA_PROBE_FAILED",
        "The file is unreadable or is not valid media",
      );
    }
    const streams = Array.isArray(result.streams)
      ? (result.streams as Array<Record<string, unknown>>)
      : [];
    const format = result.format as Record<string, unknown> | undefined;
    const formatNames =
      typeof format?.format_name === "string"
        ? format.format_name.split(",")
        : [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const audio = streams.find((stream) => stream.codec_type === "audio");
    const accepted: Record<Exclude<AssetKind, "font">, boolean> = {
      video: Boolean(video && this.containerMatches(extension, formatNames)),
      image: Boolean(
        video &&
          this.imageCodecMatches(extension, String(video.codec_name ?? "")),
      ),
      audio: Boolean(audio && this.containerMatches(extension, formatNames)),
    };
    if (!accepted[kind])
      throw badUpload(
        "MEDIA_TYPE_MISMATCH",
        `File contents do not match the selected ${kind} type`,
      );
    if (kind === "video" && (!Number(video?.width) || !Number(video?.height))) {
      throw badUpload(
        "MEDIA_METADATA_INVALID",
        "Video stream is missing dimensions",
      );
    }
    return result;
  }

  private containerMatches(extension: string, names: string[]): boolean {
    const alternatives: Record<string, string[]> = {
      ".mp4": ["mov"],
      ".m4v": ["mov"],
      ".mov": ["mov"],
      ".webm": ["webm"],
      ".mkv": ["matroska"],
      ".mp3": ["mp3"],
      ".wav": ["wav"],
      ".m4a": ["mov"],
      ".aac": ["aac"],
      ".ogg": ["ogg"],
      ".flac": ["flac"],
    };
    const expected = alternatives[extension] ?? [];
    return expected.some((format) => names.includes(format));
  }

  private imageCodecMatches(extension: string, codec: string): boolean {
    const expected: Record<string, string> = {
      ".jpg": "mjpeg",
      ".jpeg": "mjpeg",
      ".png": "png",
      ".webp": "webp",
    };
    return expected[extension] === codec;
  }

  private async probeFont(
    path: string,
    extension: string,
  ): Promise<Record<string, unknown>> {
    const file = await open(path, "r");
    let signature = "";
    let tables: string[] = [];
    try {
      const header = Buffer.alloc(12);
      const headerRead = await file.read(header, 0, header.length, 0);
      signature = header.subarray(0, 4).toString("ascii");
      const validFlavor =
        signature === "OTTO" ||
        signature === "true" ||
        signature === "typ1" ||
        header.subarray(0, 4).equals(Buffer.from([0, 1, 0, 0]));
      const count = header.readUInt16BE(4);
      const fileSize = (await file.stat()).size;
      if (
        headerRead.bytesRead < header.length ||
        !validFlavor ||
        count < 1 ||
        count > 128 ||
        12 + count * 16 > fileSize
      ) {
        throw new Error("Invalid OpenType header");
      }
      const directory = Buffer.alloc(count * 16);
      const directoryRead = await file.read(directory, 0, directory.length, 12);
      if (directoryRead.bytesRead !== directory.length)
        throw new Error("Truncated OpenType directory");
      const found = new Set<string>();
      const firstTableOffset = 12 + count * 16;
      for (let index = 0; index < count; index += 1) {
        const offset = index * 16;
        const tag = directory.toString("ascii", offset, offset + 4);
        const tableOffset = directory.readUInt32BE(offset + 8);
        const tableLength = directory.readUInt32BE(offset + 12);
        if (
          found.has(tag) ||
          tableOffset < firstTableOffset ||
          tableOffset + tableLength > fileSize
        )
          throw new Error("Invalid OpenType table bounds");
        found.add(tag);
      }
      tables = [...found];
      if (
        !found.has("cmap") ||
        !found.has("head") ||
        !found.has("maxp") ||
        !found.has("name") ||
        !["glyf", "CFF ", "CFF2"].some((tag) => found.has(tag))
      ) {
        throw new Error("OpenType font is missing required tables");
      }
      if (extension === ".otf" && signature !== "OTTO")
        throw new Error("OTF extension does not match its flavor");
    } catch {
      throw badUpload(
        "FONT_PROBE_FAILED",
        "Font file must contain a complete TTF or OpenType table directory",
      );
    } finally {
      await file.close();
    }
    return {
      format: {
        format_name: extension === ".otf" ? "opentype" : "truetype",
        tables,
      },
      streams: [],
    };
  }

  private async makeThumbnail(
    path: string,
    id: string,
    kind: Exclude<AssetKind, "font">,
    probe: Record<string, unknown>,
  ) {
    const target = resolve(this.root, "temp", `thumbnail-${id}.jpg`);
    const args = ["-hide_banner", "-loglevel", "error"];
    if (kind === "video") {
      const format = probe.format as Record<string, unknown> | undefined;
      const duration = Number(format?.duration);
      const seek = Number.isFinite(duration)
        ? Math.max(0, Math.min(1, duration / 2))
        : 0;
      args.push("-ss", seek.toFixed(3));
    }
    args.push("-i", path);
    if (kind === "audio") {
      args.push(
        "-filter_complex",
        "[0:a]showwavespic=s=320x180:colors=0xDFFF58[v]",
        "-map",
        "[v]",
      );
    } else {
      args.push(
        "-vf",
        "scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2",
      );
    }
    args.push("-frames:v", "1", "-y", target);
    try {
      await execFileAsync("ffmpeg", args, {
        windowsHide: true,
        timeout: 30_000,
        maxBuffer: 256 * 1024,
        encoding: "utf8",
      });
    } catch {
      await rm(target, { force: true });
      throw badUpload(
        "THUMBNAIL_FAILED",
        "Media was probed but a thumbnail could not be generated",
        400,
      );
    }
    return target;
  }

  private async checksum(path: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path))
      hash.update(chunk as Buffer);
    return hash.digest("hex");
  }

  private async resolveContained(storedPath: string): Promise<string> {
    if (!storedPath || isAbsolute(storedPath) || storedPath.includes("\0")) {
      throw new Error("Stored asset path is invalid");
    }
    const parts = storedPath.replace(/\\/g, "/").split("/");
    if (parts.some((part) => !part || part === "." || part === ".."))
      throw new Error("Stored asset path is unsafe");
    const root = await realpath(this.root);
    const candidate = resolve(root, ...parts);
    const actual = await realpath(candidate);
    const pathFromRoot = relative(root, actual);
    if (
      !pathFromRoot ||
      pathFromRoot === ".." ||
      pathFromRoot.startsWith(`..${sep}`) ||
      isAbsolute(pathFromRoot)
    ) {
      throw new Error("Stored asset path escapes storage");
    }
    return actual;
  }

  private optionalText(
    value: string | undefined,
    field: string,
    maximum: number,
  ): string | undefined {
    if (value === undefined || value === "") return undefined;
    const normalized = value.trim();
    if (
      !normalized ||
      normalized.length > maximum ||
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(normalized)
    ) {
      throw badUpload(
        "INVALID_METADATA",
        `${field} must be plain text with at most ${maximum} characters`,
        400,
      );
    }
    return normalized;
  }

  private parseId(value: string): string {
    const parsed = assetIdSchema.safeParse(value);
    if (!parsed.success)
      throw badUpload(
        "INVALID_ASSET_ID",
        "A valid asset UUID is required",
        400,
      );
    return parsed.data;
  }

  private serialize(asset: {
    id: string;
    originalName: string;
    displayName: string;
    kind: string;
    mimeType: string;
    storagePath: string;
    thumbnailPath: string | null;
    sizeBytes: number;
    checksum: string;
    metadata: string;
    source: string | null;
    license: string | null;
    createdAt: Date;
  }) {
    let metadata: unknown;
    try {
      metadata = JSON.parse(asset.metadata) as unknown;
    } catch {
      metadata = {};
    }
    return {
      id: asset.id,
      originalName: asset.originalName,
      displayName: asset.displayName,
      kind: asset.kind,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      checksum: asset.checksum,
      metadata,
      source: asset.source,
      license: asset.license,
      createdAt: asset.createdAt.toISOString(),
      thumbnailUrl: asset.thumbnailPath
        ? `/api/v1/assets/${asset.id}/thumbnail`
        : null,
      contentUrl: `/api/v1/assets/${asset.id}/content`,
    };
  }
}
