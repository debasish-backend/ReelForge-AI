import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Readable } from "node:stream";
import { z } from "zod";
import type { IncomingMessage } from "node:http";
import { AssetsService } from "../assets/assets.service";
import { DatabaseService } from "../database.service";
import {
  contentFieldsSchema,
  createIdeaSchema,
  generateIdeaSchema,
  ideaIdSchema,
  updateIdeaSchema,
} from "./discovery.schemas";
import { ContentProvidersService } from "./content-providers.service";

const PEXELS_API = "https://api.pexels.com/v1";
const PEXELS_LICENSE = "Pexels License";
const MAX_STOCK_BYTES = 100 * 1024 * 1024;
const STOCK_CACHE_MS = 24 * 60 * 60 * 1000;
const APPROVED_MEDIA_HOSTS = new Set([
  "images.pexels.com",
  "videos.pexels.com",
]);

type StockMedia = {
  id: string;
  type: "photo" | "video";
  alt: string;
  thumbnailUrl: string;
  photographer: string;
  photographerUrl: string;
  sourceUrl: string;
  durationSeconds?: number;
  downloadUrl: string;
  expiresAt: number;
};

type PexelsLimiterState = {
  started: number;
  count: number;
  blockedUntil: number;
};

@Injectable()
export class DiscoveryService {
  private readonly stockCache = new Map<string, StockMedia[]>();
  private readonly mediaLookup = new Map<string, StockMedia>();
  private pexelsWindow: PexelsLimiterState = {
    started: Date.now(),
    count: 0,
    blockedUntil: 0,
  };

  constructor(
    private readonly database: DatabaseService,
    private readonly assets: AssetsService,
    private readonly providers: ContentProvidersService,
    private readonly config: ConfigService,
  ) {}

  providerList() {
    return {
      providers: this.providers.list(),
      stockAvailable: Boolean(this.config.get<string>("PEXELS_API_KEY", "")),
    };
  }

  async listIdeas() {
    const rows = await this.database.contentIdea.findMany({
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
    return rows.map((row) => this.serializeIdea(row));
  }

  async createIdea(value: unknown) {
    const parsed = createIdeaSchema.safeParse(value);
    if (!parsed.success)
      this.invalid("INVALID_CONTENT_IDEA", parsed.error.issues);
    return this.serializeIdea(
      await this.database.contentIdea.create({
        data: { ...this.serializeFields(parsed.data), provider: "manual" },
      }),
    );
  }

  async generateIdea(value: unknown) {
    const parsed = generateIdeaSchema.safeParse(value);
    if (!parsed.success)
      this.invalid("INVALID_CONTENT_REQUEST", parsed.error.issues);
    const generated = await this.providers.generate(parsed.data);
    const validated = contentFieldsSchema.parse(generated.content);
    return this.serializeIdea(
      await this.database.contentIdea.create({
        data: {
          ...this.serializeFields(validated),
          provider: generated.provider,
        },
      }),
    );
  }

  async updateIdea(idValue: string, value: unknown) {
    const id = this.parseIdeaId(idValue);
    const parsed = updateIdeaSchema.safeParse(value);
    if (!parsed.success)
      this.invalid("INVALID_CONTENT_IDEA", parsed.error.issues);
    try {
      const row = await this.database.contentIdea.update({
        where: { id },
        data: this.serializeFields(parsed.data),
      });
      return this.serializeIdea(row);
    } catch (error) {
      if (this.isMissingRecord(error)) throw this.ideaNotFound();
      throw error;
    }
  }

  async removeIdea(idValue: string) {
    const id = this.parseIdeaId(idValue);
    try {
      await this.database.contentIdea.delete({ where: { id } });
      return { deleted: true };
    } catch (error) {
      if (this.isMissingRecord(error)) throw this.ideaNotFound();
      throw error;
    }
  }

  async searchStock(queryValue: unknown) {
    const parsed = stockSearchSchema.safeParse(queryValue);
    if (!parsed.success)
      this.invalid("INVALID_STOCK_SEARCH", parsed.error.issues);
    const query = parsed.data.query.replace(/\s+/g, " ").toLowerCase();
    const type = parsed.data.type;
    const cacheKey = `${type}:${query}:${parsed.data.orientation}`;
    const cached = this.stockCache.get(cacheKey);
    if (cached) return { items: cached.map(this.publicStock), cached: true };
    const key = this.config.get<string>("PEXELS_API_KEY", "");
    if (!key)
      throw new ServiceUnavailableException({
        code: "PEXELS_NOT_CONFIGURED",
        message:
          "Set PEXELS_API_KEY in the local .env file to search stock media.",
      });
    this.consumePexelsQuota();
    const url = new URL(
      `${PEXELS_API}/${type === "photo" ? "search" : "videos/search"}`,
    );
    url.searchParams.set("query", parsed.data.query.trim());
    url.searchParams.set("per_page", "12");
    if (parsed.data.orientation !== "all")
      url.searchParams.set("orientation", parsed.data.orientation);
    const payload = await this.pexelsRequest(url, key);
    const items = type === "photo" ? mapPhotos(payload) : mapVideos(payload);
    for (const item of items) this.mediaLookup.set(item.id, item);
    this.stockCache.set(cacheKey, items);
    this.pruneStockCache();
    return { items: items.map(this.publicStock), cached: false };
  }

  async importStock(mediaIdValue: string) {
    const parsedId = stockIdSchema.safeParse(mediaIdValue);
    if (!parsedId.success)
      this.invalid("INVALID_STOCK_RESULT", parsedId.error.issues);
    const mediaId = parsedId.data;
    const media = this.mediaLookup.get(mediaId);
    if (!media || media.expiresAt <= Date.now()) {
      this.mediaLookup.delete(mediaId);
      throw new NotFoundException({
        code: "STOCK_RESULT_EXPIRED",
        message: "Search for this stock result again before importing it.",
      });
    }
    const download = await this.downloadApproved(
      media.downloadUrl,
      MAX_STOCK_BYTES,
    );
    let extension: string | null;
    let bytes: Buffer;
    try {
      const contentType = download.response.headers
        .get("content-type")
        ?.split(";")[0]
        ?.toLowerCase();
      extension =
        media.type === "photo"
          ? imageExtension(contentType)
          : contentType === "video/mp4"
            ? ".mp4"
            : null;
      if (
        !extension ||
        (media.type === "photo" && !contentType?.startsWith("image/"))
      ) {
        throw new BadGatewayException({
          code: "STOCK_MEDIA_TYPE_INVALID",
          message: "Pexels returned an unsupported media type.",
        });
      }
      bytes = await readBounded(
        download.response,
        MAX_STOCK_BYTES,
        download.signal,
      );
    } finally {
      download.cleanup();
    }
    const name = `${media.type}-${media.id.replace(/[^a-zA-Z0-9-]/g, "-")}${extension}`;
    const attribution = `${media.type === "photo" ? "Photo" : "Video"} by ${media.photographer} on Pexels`;
    const source = `${attribution} (${media.sourceUrl}); ${media.photographerUrl}`;
    const stream = Readable.from([bytes]) as Readable & {
      headers: Record<string, string>;
    };
    stream.headers = {
      "content-type": "application/octet-stream",
      "content-length": String(bytes.length),
    };
    const imported = await this.assets.importStream(stream as IncomingMessage, {
      kind: media.type === "photo" ? "image" : "video",
      name,
      license: PEXELS_LICENSE,
      source,
    });
    let persisted = imported;
    if (imported.deduplicated) {
      const existing = imported.asset as {
        id: string;
        source?: string | null;
        license?: string | null;
      };
      const mergedLicense = [
        ...new Set([existing.license, PEXELS_LICENSE].filter(Boolean)),
      ].join("; ");
      const mergedSource = [
        ...new Set([existing.source, source].filter(Boolean)),
      ].join(" | ");
      persisted = {
        ...imported,
        asset: await this.assets.update(existing.id, {
          license: mergedLicense,
          source: mergedSource,
        }),
      };
    }
    return {
      ...persisted,
      attribution,
      sourceUrl: media.sourceUrl,
      license: PEXELS_LICENSE,
    };
  }

  private async pexelsRequest(url: URL, key: string): Promise<unknown> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(url, {
        headers: { Authorization: key, Accept: "application/json" },
        signal: controller.signal,
        redirect: "error",
      });
      if (response.status === 429) {
        throw rateLimited(response.headers.get("retry-after"));
      }
      const remaining = Number(response.headers.get("x-ratelimit-remaining"));
      const resetEpoch = Number(response.headers.get("x-ratelimit-reset"));
      if (
        response.ok &&
        remaining === 0 &&
        Number.isFinite(resetEpoch) &&
        resetEpoch > Date.now() / 1000
      ) {
        this.pexelsWindow.blockedUntil = resetEpoch * 1000;
      }
      if (!response.ok)
        throw new BadGatewayException({
          code: "PEXELS_REQUEST_FAILED",
          message: `Pexels returned HTTP ${response.status}.`,
        });
      const text = await boundedText(response, 2 * 1024 * 1024);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new BadGatewayException({
          code: "PEXELS_RESPONSE_INVALID",
          message: "Pexels returned invalid JSON.",
        });
      }
    } catch (error) {
      if (
        error instanceof BadGatewayException ||
        error instanceof HttpException
      )
        throw error;
      throw new ServiceUnavailableException({
        code: controller.signal.aborted
          ? "PEXELS_TIMEOUT"
          : "PEXELS_UNREACHABLE",
        message: controller.signal.aborted
          ? "Pexels did not respond within 12 seconds."
          : "Pexels could not be reached.",
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private async downloadApproved(
    initialUrl: string,
    maxBytes: number,
  ): Promise<{ response: Response; cleanup: () => void; signal: AbortSignal }> {
    let current = validateMediaUrl(initialUrl);
    for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 120_000);
      let response: Response;
      try {
        response = await fetch(current, {
          redirect: "manual",
          signal: controller.signal,
        });
      } catch {
        clearTimeout(timeout);
        throw new ServiceUnavailableException({
          code: "STOCK_DOWNLOAD_FAILED",
          message: "Pexels media download failed or timed out.",
        });
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        clearTimeout(timeout);
        if (redirectCount === 3)
          throw new BadGatewayException({
            code: "STOCK_REDIRECT_LIMIT",
            message: "Pexels media exceeded the redirect limit.",
          });
        const location = response.headers.get("location");
        if (!location)
          throw new BadGatewayException({
            code: "STOCK_REDIRECT_INVALID",
            message: "Pexels returned a redirect without a location.",
          });
        current = validateMediaUrl(new URL(location, current).toString());
        continue;
      }
      if (response.status === 429) {
        clearTimeout(timeout);
        throw rateLimited(response.headers.get("retry-after"));
      }
      if (!response.ok) {
        clearTimeout(timeout);
        throw new BadGatewayException({
          code: "STOCK_DOWNLOAD_FAILED",
          message: `Pexels media download returned HTTP ${response.status}.`,
        });
      }
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > maxBytes) {
        clearTimeout(timeout);
        throw new BadGatewayException({
          code: "STOCK_TOO_LARGE",
          message: "Pexels media exceeds the 100 MiB import limit.",
        });
      }
      return {
        response,
        signal: controller.signal,
        cleanup: () => clearTimeout(timeout),
      };
    }
    throw new BadGatewayException({
      code: "STOCK_REDIRECT_LIMIT",
      message: "Pexels media exceeded the redirect limit.",
    });
  }

  private consumePexelsQuota() {
    const now = Date.now();
    if (
      now >= this.pexelsWindow.blockedUntil &&
      now - this.pexelsWindow.started >= 60 * 60_000
    )
      this.pexelsWindow = { started: now, count: 0, blockedUntil: 0 };
    if (now < this.pexelsWindow.blockedUntil)
      throw rateLimited(
        String(Math.ceil((this.pexelsWindow.blockedUntil - now) / 1000)),
      );
    if (this.pexelsWindow.count >= 200) throw rateLimited("3600");
    this.pexelsWindow.count += 1;
  }

  private pruneStockCache() {
    const now = Date.now();
    for (const [key, results] of this.stockCache) {
      if (!results.length || results[0]!.expiresAt <= now) {
        this.stockCache.delete(key);
        for (const result of results) this.mediaLookup.delete(result.id);
      }
    }
    while (this.stockCache.size > 100) {
      const oldest = this.stockCache.keys().next().value as string | undefined;
      if (!oldest) break;
      const results = this.stockCache.get(oldest) ?? [];
      this.stockCache.delete(oldest);
      for (const result of results) this.mediaLookup.delete(result.id);
    }
  }

  private publicStock(media: StockMedia) {
    return {
      id: media.id,
      type: media.type,
      alt: media.alt,
      thumbnailUrl: media.thumbnailUrl,
      photographer: media.photographer,
      photographerUrl: media.photographerUrl,
      sourceUrl: media.sourceUrl,
      durationSeconds: media.durationSeconds,
    };
  }

  private serializeFields(fields: import("./discovery.schemas").ContentFields) {
    return {
      topic: fields.topic,
      language: fields.language,
      hook: fields.hook,
      scenes: JSON.stringify(fields.scenes),
      caption: fields.caption,
      hashtags: JSON.stringify(fields.hashtags),
    };
  }

  private serializeIdea(row: {
    id: string;
    provider: string;
    topic: string;
    language: string;
    hook: string;
    scenes: string;
    caption: string;
    hashtags: string;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      provider: row.provider,
      topic: row.topic,
      language: row.language,
      hook: row.hook,
      scenes: JSON.parse(row.scenes) as unknown,
      caption: row.caption,
      hashtags: JSON.parse(row.hashtags) as unknown,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private parseIdeaId(value: string) {
    const parsed = ideaIdSchema.safeParse(value);
    if (!parsed.success)
      this.invalid("INVALID_CONTENT_ID", parsed.error.issues);
    return parsed.data;
  }
  private invalid(code: string, details: unknown): never {
    throw new BadRequestException({
      code,
      message: "The content request is invalid.",
      details,
    });
  }
  private ideaNotFound() {
    return new NotFoundException({
      code: "CONTENT_IDEA_NOT_FOUND",
      message: "Content idea was not found.",
    });
  }
  private isMissingRecord(error: unknown) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2025"
    );
  }
}

const stockSearchSchema = z
  .object({
    query: z.string().trim().min(2).max(120),
    type: z.enum(["photo", "video"]).default("photo"),
    orientation: z
      .enum(["all", "portrait", "landscape", "square"])
      .default("portrait"),
  })
  .strict();

const stockIdSchema = z.string().regex(/^(photo|video):[1-9][0-9]{0,19}$/);
function rateLimited(value: string | null): HttpException {
  const retryAfter = value && /^\d{1,5}$/.test(value) ? Number(value) : 60;
  return new HttpException(
    {
      code: "PEXELS_RATE_LIMITED",
      message: "Pexels rate limit was reached. Try again later.",
      retryAfterSeconds: retryAfter,
    },
    429,
  );
}

async function boundedText(
  response: Response,
  maximum: number,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        throw new BadGatewayException({
          code: "PEXELS_RESPONSE_TOO_LARGE",
          message: "Pexels returned an unexpectedly large response.",
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(
    Buffer.concat(
      chunks.map((chunk) => Buffer.from(chunk)),
      size,
    ),
  );
}

function mapPhotos(payload: unknown): StockMedia[] {
  const photos = (payload as { photos?: unknown })?.photos;
  if (!Array.isArray(photos))
    throw new BadGatewayException({
      code: "PEXELS_RESPONSE_INVALID",
      message: "Pexels photo search response is missing its results.",
    });
  return photos.slice(0, 12).flatMap((value): StockMedia[] => {
    const photo = value as Record<string, unknown>;
    const src = photo.src as Record<string, unknown> | undefined;
    const id = typeof photo.id === "number" ? String(photo.id) : "";
    const photographer =
      typeof photo.photographer === "string"
        ? photo.photographer.slice(0, 120)
        : "Pexels contributor";
    const downloadUrl =
      typeof src?.large2x === "string"
        ? src.large2x
        : typeof src?.original === "string"
          ? src.original
          : "";
    const thumbnailUrl =
      typeof src?.medium === "string"
        ? src.medium
        : typeof src?.small === "string"
          ? src.small
          : "";
    const sourceUrl = typeof photo.url === "string" ? photo.url : "";
    if (
      !/^\d+$/.test(id) ||
      !isPexelsPage(sourceUrl) ||
      !safeAssetUrl(downloadUrl, "images.pexels.com") ||
      !safeAssetUrl(thumbnailUrl, "images.pexels.com")
    )
      return [];
    return [
      {
        id: `photo:${id}`,
        type: "photo",
        alt:
          typeof photo.alt === "string"
            ? photo.alt.slice(0, 500)
            : "Pexels photo",
        thumbnailUrl,
        photographer,
        photographerUrl: isPexelsPage(String(photo.photographer_url ?? ""))
          ? String(photo.photographer_url)
          : sourceUrl,
        sourceUrl,
        downloadUrl,
        expiresAt: Date.now() + STOCK_CACHE_MS,
      },
    ];
  });
}

function mapVideos(payload: unknown): StockMedia[] {
  const videos = (payload as { videos?: unknown })?.videos;
  if (!Array.isArray(videos))
    throw new BadGatewayException({
      code: "PEXELS_RESPONSE_INVALID",
      message: "Pexels video search response is missing its results.",
    });
  return videos.slice(0, 12).flatMap((value): StockMedia[] => {
    const video = value as Record<string, unknown>;
    const id = typeof video.id === "number" ? String(video.id) : "";
    const files = Array.isArray(video.video_files)
      ? (video.video_files as Array<Record<string, unknown>>)
      : [];
    const candidates = files.filter(
      (file) =>
        file.file_type === "video/mp4" &&
        typeof file.link === "string" &&
        safeAssetUrl(String(file.link), "videos.pexels.com"),
    );
    candidates.sort((a, b) => Number(a.height ?? 0) - Number(b.height ?? 0));
    const selected =
      candidates.find((file) => Number(file.height ?? 0) >= 720) ??
      candidates.at(-1);
    const image = typeof video.image === "string" ? video.image : "";
    const sourceUrl = typeof video.url === "string" ? video.url : "";
    if (
      !/^\d+$/.test(id) ||
      !selected ||
      !safeAssetUrl(image, "images.pexels.com") ||
      !isPexelsPage(sourceUrl)
    )
      return [];
    const user = video.user as Record<string, unknown> | undefined;
    const photographer =
      typeof user?.name === "string"
        ? user.name.slice(0, 120)
        : "Pexels contributor";
    return [
      {
        id: `video:${id}`,
        type: "video",
        alt: "Pexels stock video",
        thumbnailUrl: image,
        photographer,
        photographerUrl: isPexelsPage(String(user?.url ?? ""))
          ? String(user?.url)
          : sourceUrl,
        sourceUrl,
        downloadUrl: String(selected.link),
        durationSeconds:
          typeof video.duration === "number" ? video.duration : undefined,
        expiresAt: Date.now() + STOCK_CACHE_MS,
      },
    ];
  });
}

function validateMediaUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !APPROVED_MEDIA_HOSTS.has(url.hostname)
  ) {
    throw new BadGatewayException({
      code: "STOCK_HOST_REJECTED",
      message: "Pexels media URL used an unapproved host.",
    });
  }
  return url;
}
function safeAssetUrl(value: string, host: string) {
  try {
    return (
      new URL(value).protocol === "https:" &&
      new URL(value).hostname === host &&
      !new URL(value).username &&
      !new URL(value).password
    );
  } catch {
    return false;
  }
}
function isPexelsPage(value: string) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "pexels.com" || url.hostname === "www.pexels.com") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
function imageExtension(contentType: string | undefined) {
  if (contentType === "image/jpeg") return ".jpg";
  if (contentType === "image/png") return ".png";
  if (contentType === "image/webp") return ".webp";
  return null;
}
async function readBounded(
  response: Response,
  maximum: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!response.body)
    throw new BadGatewayException({
      code: "STOCK_DOWNLOAD_EMPTY",
      message: "Pexels returned an empty media response.",
    });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await reader.cancel();
        throw new BadGatewayException({
          code: "STOCK_TOO_LARGE",
          message: "Pexels media exceeds the 100 MiB import limit.",
        });
      }
      chunks.push(value);
    }
  } catch (error) {
    if (signal?.aborted)
      throw new ServiceUnavailableException({
        code: "STOCK_DOWNLOAD_TIMEOUT",
        message: "Pexels media download exceeded its two-minute limit.",
      });
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    length,
  );
}
