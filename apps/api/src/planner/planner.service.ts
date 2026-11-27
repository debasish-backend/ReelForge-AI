import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AssetsService } from "../assets/assets.service";
import { DatabaseService } from "../database.service";
import { RenderQueueService } from "../render-queue/render-queue.service";
import {
  analyticsInputSchema,
  calendarCreateSchema,
  calendarIdSchema,
  calendarUpdateSchema,
  dateRangeSchema,
} from "./planner.schemas";

const INCLUDE = {
  renderJob: { include: { export: true } },
  coverAsset: true,
  analytics: true,
} satisfies Prisma.CalendarEntryInclude;
type CalendarWithDetails = Prisma.CalendarEntryGetPayload<{
  include: typeof INCLUDE;
}>;
type MetricKey =
  | "reach"
  | "watchTimeSeconds"
  | "saves"
  | "shares"
  | "followersGained";
const METRICS: MetricKey[] = [
  "reach",
  "watchTimeSeconds",
  "saves",
  "shares",
  "followersGained",
];

function invalid(message: string, details?: unknown): never {
  throw new BadRequestException({
    code: "INVALID_PLANNER_REQUEST",
    message,
    ...(details === undefined ? {} : { details }),
  });
}

function parse<Schema extends z.ZodTypeAny>(
  schema: Schema,
  value: unknown,
  message: string,
): z.infer<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) invalid(message, result.error?.issues);
  return result.data;
}

function dateBounds(value: unknown) {
  const range = parse(dateRangeSchema, value, "Choose valid calendar dates");
  const fromDay = new Date(`${range.from}T00:00:00.000Z`);
  const lastDay = new Date(`${range.to}T00:00:00.000Z`);
  if (
    !Number.isFinite(fromDay.getTime()) ||
    fromDay.toISOString().slice(0, 10) !== range.from ||
    !Number.isFinite(lastDay.getTime()) ||
    lastDay.toISOString().slice(0, 10) !== range.to
  )
    invalid("Date range contains an invalid calendar date");
  const days = Math.round((lastDay.getTime() - fromDay.getTime()) / 86_400_000);
  if (!Number.isFinite(days) || days < 0 || days > 30)
    invalid("Date range must be between one and 31 days");
  const timezoneOffset = Number(range.timezoneOffsetMinutes ?? 0);
  if (
    !Number.isInteger(timezoneOffset) ||
    timezoneOffset < -840 ||
    timezoneOffset > 840
  )
    invalid("Timezone offset must be between -14 and +14 hours");
  const from = new Date(fromDay.getTime() + timezoneOffset * 60_000);
  const to = new Date(lastDay.getTime() + 86_400_000 + timezoneOffset * 60_000);
  return { from, to, fromDate: range.from, toDate: range.to };
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function fileForCover(mimeType: string): {
  fileName: string;
  mimeType: string;
} {
  const known: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
  };
  const extension = known[mimeType];
  if (!extension)
    throw new ConflictException({
      code: "COVER_FORMAT_UNSUPPORTED",
      message: "Use a PNG, JPEG or WebP image for the publishing cover",
    });
  return { fileName: `cover.${extension}`, mimeType };
}

@Injectable()
export class PlannerService {
  constructor(
    private readonly database: DatabaseService,
    private readonly assets: AssetsService,
    private readonly queue: RenderQueueService,
  ) {}

  async listCalendar(query: unknown) {
    const bounds = dateBounds(query);
    const entries = await this.database.calendarEntry.findMany({
      where: { scheduledAt: { gte: bounds.from, lt: bounds.to } },
      include: INCLUDE,
      orderBy: [{ scheduledAt: "asc" }, { createdAt: "asc" }],
      take: 500,
    });
    return {
      from: bounds.fromDate,
      to: bounds.toDate,
      items: entries.map((entry) => this.serialize(entry)),
    };
  }

  async listCompletedExports() {
    const jobs = await this.database.renderJob.findMany({
      where: { status: "COMPLETED", export: { isNot: null } },
      include: { export: true },
      orderBy: { completedAt: "desc" },
      take: 100,
    });
    return jobs.map((job) => ({
      id: job.id,
      projectName: job.projectName,
      profile: job.profile,
      completedAt: job.completedAt?.toISOString() ?? null,
      export: {
        id: job.export!.id,
        checksum: job.export!.checksum,
        sizeBytes: job.export!.sizeBytes,
        downloadUrl: `/api/v1/render-jobs/${job.id}/export`,
      },
    }));
  }

  async create(value: unknown) {
    const input = parse(
      calendarCreateSchema,
      value,
      "Calendar entry is invalid",
    );
    if (input.renderJobId) await this.requireCompletedExport(input.renderJobId);
    if (input.coverAssetId) await this.requireCover(input.coverAssetId);
    const created = await this.database.calendarEntry.create({
      data: {
        id: randomUUID(),
        title: input.title,
        platform: input.platform,
        scheduledAt: new Date(input.scheduledAt),
        caption: input.caption,
        hashtags: JSON.stringify(input.hashtags),
        renderJobId: input.renderJobId ?? null,
        coverAssetId: input.coverAssetId ?? null,
      },
      include: INCLUDE,
    });
    return this.serialize(created);
  }

  async get(idValue: string) {
    return this.serialize(await this.load(idValue));
  }

  async update(idValue: string, value: unknown) {
    const id = this.parseId(idValue);
    const current = await this.load(id);
    const patch = parse(
      calendarUpdateSchema,
      value,
      "Calendar update is invalid",
    );
    if (
      current.status === "PUBLISHED" &&
      patch.status &&
      patch.status !== "PUBLISHED"
    )
      throw new ConflictException({
        code: "PUBLISHED_ENTRY_LOCKED",
        message: "A published entry cannot be changed back to a draft status",
      });

    const nextRenderJobId =
      patch.renderJobId === undefined ? current.renderJobId : patch.renderJobId;
    const nextCoverAssetId =
      patch.coverAssetId === undefined
        ? current.coverAssetId
        : patch.coverAssetId;
    const nextStatus = patch.status ?? current.status;
    if (nextRenderJobId) await this.requireCompletedExport(nextRenderJobId);
    if (nextCoverAssetId) await this.requireCover(nextCoverAssetId);
    if (nextStatus === "READY") {
      if (!nextRenderJobId)
        invalid("Select a completed render before marking this entry ready");
      if (!nextCoverAssetId)
        invalid("Select a cover image before marking this entry ready");
    }
    const nextUrl =
      patch.publishedUrl === undefined
        ? current.publishedUrl
        : patch.publishedUrl;
    const nextPublishedAt =
      patch.publishedAt === undefined ? current.publishedAt : patch.publishedAt;
    if (nextStatus === "PUBLISHED") {
      if (!nextUrl)
        invalid("Add the published URL before marking this entry published");
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(nextUrl);
      } catch {
        invalid("Published URL must be a valid HTTP or HTTPS URL");
      }
      if (parsedUrl!.protocol !== "https:" && parsedUrl!.protocol !== "http:")
        invalid("Published URL must use HTTP or HTTPS");
    }
    const updated = await this.database.calendarEntry.update({
      where: { id },
      data: {
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.platform === undefined ? {} : { platform: patch.platform }),
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.scheduledAt === undefined
          ? {}
          : { scheduledAt: new Date(patch.scheduledAt) }),
        ...(patch.caption === undefined ? {} : { caption: patch.caption }),
        ...(patch.hashtags === undefined
          ? {}
          : { hashtags: JSON.stringify(patch.hashtags) }),
        ...(patch.renderJobId === undefined
          ? {}
          : { renderJobId: patch.renderJobId }),
        ...(patch.coverAssetId === undefined
          ? {}
          : { coverAssetId: patch.coverAssetId }),
        ...(patch.publishedUrl === undefined
          ? {}
          : { publishedUrl: patch.publishedUrl }),
        ...(patch.publishedAt === undefined
          ? {}
          : {
              publishedAt: patch.publishedAt
                ? new Date(patch.publishedAt)
                : null,
            }),
        ...(nextStatus === "PUBLISHED" && !nextPublishedAt
          ? { publishedAt: new Date() }
          : {}),
      },
      include: INCLUDE,
    });
    return this.serialize(updated);
  }

  async remove(idValue: string) {
    const id = this.parseId(idValue);
    const entry = await this.load(id);
    if (entry.status === "PUBLISHED")
      throw new ConflictException({
        code: "PUBLISHED_ENTRY_LOCKED",
        message: "Published history cannot be deleted",
      });
    await this.database.calendarEntry.delete({ where: { id } });
    return { id, deleted: true };
  }

  async saveAnalytics(idValue: string, value: unknown) {
    const id = this.parseId(idValue);
    const input = parse(
      analyticsInputSchema,
      value,
      "Analytics metrics are invalid",
    );
    const entry = await this.load(id);
    if (entry.status !== "PUBLISHED")
      throw new ConflictException({
        code: "ANALYTICS_REQUIRES_PUBLISHED",
        message: "Metrics can be recorded after you mark the post as published",
      });
    const data: Prisma.AnalyticsRecordUncheckedCreateInput = {
      calendarEntryId: id,
      reach:
        input.reach === undefined
          ? (entry.analytics?.reach ?? null)
          : input.reach,
      watchTimeSeconds:
        input.watchTimeSeconds === undefined
          ? (entry.analytics?.watchTimeSeconds ?? null)
          : input.watchTimeSeconds,
      saves:
        input.saves === undefined
          ? (entry.analytics?.saves ?? null)
          : input.saves,
      shares:
        input.shares === undefined
          ? (entry.analytics?.shares ?? null)
          : input.shares,
      followersGained:
        input.followersGained === undefined
          ? (entry.analytics?.followersGained ?? null)
          : input.followersGained,
      recordedAt: new Date(),
    };
    const update: Prisma.AnalyticsRecordUpdateInput = {
      recordedAt: new Date(),
    };
    for (const key of METRICS) {
      if (Object.hasOwn(input, key)) update[key] = input[key] ?? null;
    }
    const metrics = await this.database.analyticsRecord.upsert({
      where: { calendarEntryId: id },
      create: data,
      update,
    });
    return { calendarEntryId: id, ...this.serializeAnalytics(metrics) };
  }

  async dashboard(query: unknown) {
    const bounds = dateBounds(query);
    const entries = await this.database.calendarEntry.findMany({
      where: {
        status: "PUBLISHED",
        publishedAt: { gte: bounds.from, lt: bounds.to },
      },
      include: { analytics: true },
      orderBy: { publishedAt: "asc" },
      take: 500,
    });
    const metrics = Object.fromEntries(
      METRICS.map((key) => {
        const known = entries
          .map((entry) => entry.analytics?.[key] ?? null)
          .filter((value): value is number => value !== null);
        const total = known.reduce((sum, value) => sum + value, 0);
        return [
          key,
          {
            value: known.length ? Number(total.toFixed(3)) : null,
            knownEntries: known.length,
            totalEntries: entries.length,
            complete: entries.length > 0 && known.length === entries.length,
          },
        ];
      }),
    ) as Record<
      MetricKey,
      {
        value: number | null;
        knownEntries: number;
        totalEntries: number;
        complete: boolean;
      }
    >;
    const eligible = entries
      .map((entry) => entry.analytics)
      .filter(
        (record): record is NonNullable<typeof record> =>
          record !== null &&
          record.reach !== null &&
          record.followersGained !== null,
      );
    const eligibleReach = eligible.reduce(
      (sum, record) => sum + record.reach!,
      0,
    );
    const eligibleFollowers = eligible.reduce(
      (sum, record) => sum + record.followersGained!,
      0,
    );
    return {
      from: bounds.fromDate,
      to: bounds.toDate,
      publishedEntries: entries.length,
      metrics,
      followerConversionRatePercent: {
        value:
          eligible.length && eligibleReach > 0
            ? Number(((eligibleFollowers / eligibleReach) * 100).toFixed(2))
            : null,
        eligibleEntries: eligible.length,
        totalEntries: entries.length,
      },
    };
  }

  async csv(query: unknown) {
    const bounds = dateBounds(query);
    const entries = await this.database.calendarEntry.findMany({
      where: { scheduledAt: { gte: bounds.from, lt: bounds.to } },
      include: INCLUDE,
      orderBy: [{ scheduledAt: "asc" }, { createdAt: "asc" }],
      take: 500,
    });
    const columns = [
      "entry_id",
      "title",
      "platform",
      "status",
      "scheduled_at",
      "render_job_id",
      "cover_asset_id",
      "export_checksum",
      "export_bytes",
      "caption",
      "hashtags",
      "published_url",
      "published_at",
      "reach",
      "watch_time_seconds",
      "saves",
      "shares",
      "followers_gained",
    ];
    const rows = entries.map((entry) =>
      [
        entry.id,
        entry.title,
        entry.platform,
        entry.status,
        entry.scheduledAt?.toISOString(),
        entry.renderJobId,
        entry.coverAssetId,
        entry.renderJob?.export?.checksum,
        entry.renderJob?.export?.sizeBytes,
        entry.caption,
        (JSON.parse(entry.hashtags) as string[]).join(" "),
        entry.publishedUrl,
        entry.publishedAt?.toISOString(),
        entry.analytics?.reach,
        entry.analytics?.watchTimeSeconds,
        entry.analytics?.saves,
        entry.analytics?.shares,
        entry.analytics?.followersGained,
      ]
        .map(csvCell)
        .join(","),
    );
    return `${columns.join(",")}\r\n${rows.join("\r\n")}${rows.length ? "\r\n" : ""}`;
  }

  async resolveBundle(idValue: string) {
    const entry = await this.load(idValue);
    if (entry.status !== "READY" && entry.status !== "PUBLISHED")
      throw new ConflictException({
        code: "POST_NOT_READY",
        message: "Mark the post ready before exporting a publishing bundle",
      });
    if (!entry.renderJobId || !entry.coverAssetId)
      throw new ConflictException({
        code: "PUBLISHING_BUNDLE_INCOMPLETE",
        message: "A completed reel export and local cover image are required",
      });
    const [{ path: videoPath, export: exportRecord }, cover] =
      await Promise.all([
        this.queue.resolveExport(entry.renderJobId),
        this.assets.resolveContent(entry.coverAssetId),
      ]);
    if (cover.asset.kind !== "image")
      invalid("Publishing cover must be an imported image asset");
    const image = fileForCover(cover.asset.mimeType);
    const hashtags = JSON.parse(entry.hashtags) as string[];
    const caption = [entry.caption.trim(), hashtags.join(" ")]
      .filter(Boolean)
      .join("\n\n");
    return {
      id: entry.id,
      videoPath,
      coverPath: cover.path,
      coverFileName: image.fileName,
      caption,
      metadata: {
        calendarEntryId: entry.id,
        title: entry.title,
        platform: entry.platform,
        status: entry.status,
        scheduledAt: entry.scheduledAt.toISOString(),
        publishedUrl: entry.publishedUrl,
        publishedAt: entry.publishedAt?.toISOString() ?? null,
        renderJobId: entry.renderJobId,
        exportId: exportRecord.id,
        exportChecksum: exportRecord.checksum,
        coverAssetId: entry.coverAssetId,
      },
    };
  }

  private async requireCompletedExport(renderJobId: string) {
    const job = await this.database.renderJob.findUnique({
      where: { id: renderJobId },
      include: { export: true },
    });
    if (!job)
      throw new NotFoundException({
        code: "RENDER_JOB_NOT_FOUND",
        message: "Render job was not found",
      });
    if (job.status !== "COMPLETED" || !job.export)
      throw new ConflictException({
        code: "RENDER_NOT_COMPLETE",
        message:
          "Only a completed render export can be linked to a calendar post",
      });
    return job;
  }

  private async requireCover(assetId: string) {
    const { asset } = await this.assets.resolveContent(assetId);
    if (asset.kind !== "image")
      invalid("Publishing cover must be an imported image asset");
    fileForCover(asset.mimeType);
    return asset;
  }

  private async load(idValue: string): Promise<CalendarWithDetails> {
    const id = this.parseId(idValue);
    const entry = await this.database.calendarEntry.findUnique({
      where: { id },
      include: INCLUDE,
    });
    if (!entry)
      throw new NotFoundException({
        code: "CALENDAR_ENTRY_NOT_FOUND",
        message: "Calendar entry was not found",
      });
    return entry;
  }

  private parseId(value: string): string {
    const result = calendarIdSchema.safeParse(value);
    if (!result.success) invalid("Calendar entry ID is invalid");
    return result.data;
  }

  private serialize(entry: CalendarWithDetails) {
    return {
      id: entry.id,
      title: entry.title,
      platform: entry.platform,
      status: entry.status,
      scheduledAt: entry.scheduledAt.toISOString(),
      caption: entry.caption,
      hashtags: JSON.parse(entry.hashtags) as string[],
      renderJobId: entry.renderJobId,
      render: entry.renderJob
        ? {
            id: entry.renderJob.id,
            projectName: entry.renderJob.projectName,
            profile: entry.renderJob.profile,
            status: entry.renderJob.status,
            export: entry.renderJob.export
              ? {
                  id: entry.renderJob.export.id,
                  checksum: entry.renderJob.export.checksum,
                  sizeBytes: entry.renderJob.export.sizeBytes,
                  downloadUrl: `/api/v1/render-jobs/${entry.renderJob.id}/export`,
                }
              : null,
          }
        : null,
      cover: entry.coverAsset
        ? {
            id: entry.coverAsset.id,
            name: entry.coverAsset.displayName,
            mimeType: entry.coverAsset.mimeType,
            thumbnailUrl: `/api/v1/assets/${entry.coverAsset.id}/thumbnail`,
          }
        : null,
      publishedUrl: entry.publishedUrl,
      publishedAt: entry.publishedAt?.toISOString() ?? null,
      analytics: entry.analytics
        ? this.serializeAnalytics(entry.analytics)
        : null,
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
    };
  }

  private serializeAnalytics(record: {
    reach: number | null;
    watchTimeSeconds: number | null;
    saves: number | null;
    shares: number | null;
    followersGained: number | null;
    recordedAt: Date;
  }) {
    return {
      reach: record.reach,
      watchTimeSeconds: record.watchTimeSeconds,
      saves: record.saves,
      shares: record.shares,
      followersGained: record.followersGained,
      recordedAt: record.recordedAt.toISOString(),
    };
  }
}
