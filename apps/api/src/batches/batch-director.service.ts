import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { DatabaseService } from "../database.service";
import { ProjectsService } from "../projects/projects.service";
import { RenderQueueService } from "../render-queue/render-queue.service";
import { CATALOG, type TemplateDesign } from "../templates/catalog";
import { ContentProvidersService } from "../discovery/content-providers.service";
import {
  batchEnqueueSchema,
  batchIdSchema,
  batchImportSchema,
  batchReelIdSchema,
  batchRowSchema,
  directorSuggestionSchema,
  type BatchRow,
} from "./batch.schemas";

const MAX_ROWS = 100;
const FPS = 30;
type RowError = { field: string; message: string };
type ScenePlan = BatchRow["scenes"][number] & {
  startFrame: number;
  durationFrames: number;
};
type DirectorPlan = {
  templateSlug: string;
  totalFrames: number;
  scenes: ScenePlan[];
  directorNotes: string[];
};
type PreparedRow = {
  rowNumber: number;
  reelId: string;
  input: Record<string, unknown>;
  fingerprint: string;
  errors: RowError[];
  plan: DirectorPlan | null;
};
type BatchWithItems = Prisma.ReelBatchGetPayload<{
  include: { items: { include: { renderJob: { include: { export: true } } } } };
}>;

function badRequest(code: string, message: string, details?: unknown): never {
  throw new BadRequestException({
    code,
    message,
    ...(details === undefined ? {} : { details }),
  });
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function reelId(): string {
  return `reel-${randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

function numeric(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (
    typeof value === "string" &&
    value.trim() &&
    Number.isFinite(Number(value))
  )
    return Number(value);
  throw new Error(`${field} must be a number`);
}

function splitWords(value: string): string[] {
  return value
    .split(/[|,;\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeScene(
  value: unknown,
  index: number,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { text: "", visualKeywords: [] };
  const scene = value as Record<string, unknown>;
  const result: Record<string, unknown> = {
    text: scene.text,
    visualKeywords: Array.isArray(scene.visualKeywords)
      ? scene.visualKeywords
      : typeof scene.visualKeywords === "string"
        ? splitWords(scene.visualKeywords)
        : [],
  };
  const duration = numeric(
    scene.durationSeconds,
    `scenes[${index}].durationSeconds`,
  );
  if (duration !== undefined) result.durationSeconds = duration;
  if (scene.assetId !== undefined && scene.assetId !== "")
    result.assetId = scene.assetId;
  return result;
}

function normalizeRow(raw: unknown): {
  input: Record<string, unknown>;
  unknownFields: string[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { input: {}, unknownFields: [] };
  const row = raw as Record<string, unknown>;
  const known = new Set([
    "reelId",
    "reel_id",
    "topic",
    "language",
    "hook",
    "caption",
    "hashtags",
    "template",
    "templateSlug",
    "template_slug",
    "durationSeconds",
    "duration_seconds",
    "scenes",
    "scenes_json",
    "sceneTexts",
    "scene_texts",
    "duration",
    "fontAssetId",
    "font_asset_id",
  ]);
  const unknownFields = Object.keys(row).filter(
    (key) =>
      !known.has(key) &&
      !/^scene_[1-9][0-2]?_(text|duration_seconds|visual_keywords|asset_id)$/.test(
        key,
      ),
  );
  let scenes: unknown[] = [];
  const sceneValue = row.scenes ?? row.scenes_json;
  if (Array.isArray(sceneValue)) scenes = sceneValue;
  else if (typeof sceneValue === "string" && sceneValue.trim()) {
    try {
      const parsed = JSON.parse(sceneValue) as unknown;
      if (Array.isArray(parsed)) scenes = parsed;
    } catch {
      scenes = [];
    }
  }
  if (!scenes.length) {
    const textList = row.sceneTexts ?? row.scene_texts;
    if (typeof textList === "string" && textList.trim()) {
      scenes = textList
        .split("|")
        .map((text) => ({ text: text.trim(), visualKeywords: [] }));
    } else {
      for (let index = 1; index <= 12; index += 1) {
        const prefix = `scene_${index}_`;
        const text = row[`${prefix}text`];
        if (text === undefined || text === "") continue;
        const scene: Record<string, unknown> = {
          text,
          visualKeywords:
            typeof row[`${prefix}visual_keywords`] === "string"
              ? splitWords(String(row[`${prefix}visual_keywords`]))
              : [],
        };
        const duration = numeric(
          row[`${prefix}duration_seconds`],
          `${prefix}duration_seconds`,
        );
        if (duration !== undefined) scene.durationSeconds = duration;
        if (
          typeof row[`${prefix}asset_id`] === "string" &&
          row[`${prefix}asset_id`]
        )
          scene.assetId = row[`${prefix}asset_id`];
        scenes.push(scene);
      }
    }
  }
  const input: Record<string, unknown> = {
    topic: row.topic,
    language: row.language,
    hook: row.hook,
    caption: typeof row.caption === "string" ? row.caption : "",
    hashtags: Array.isArray(row.hashtags)
      ? row.hashtags
      : typeof row.hashtags === "string"
        ? splitWords(row.hashtags)
        : [],
    scenes: scenes.map(normalizeScene),
  };
  const providedReelId = row.reelId ?? row.reel_id;
  const templateSlug = row.templateSlug ?? row.template_slug ?? row.template;
  const durationSeconds = numeric(
    row.durationSeconds ?? row.duration_seconds ?? row.duration,
    "durationSeconds",
  );
  if (providedReelId !== undefined && providedReelId !== "")
    input.reelId = providedReelId;
  if (templateSlug !== undefined && templateSlug !== "")
    input.templateSlug = templateSlug;
  const fontAssetId = row.fontAssetId ?? row.font_asset_id;
  if (fontAssetId !== undefined && fontAssetId !== "")
    input.fontAssetId = fontAssetId;
  if (durationSeconds !== undefined) input.durationSeconds = durationSeconds;
  return { input, unknownFields };
}

function parseCsv(text: string): Array<Record<string, unknown>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
      continue;
    }
    if (char === '"') {
      if (cell.length)
        badRequest("CSV_INVALID", "A quoted CSV cell must begin with a quote");
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell);
      cell = "";
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (quoted)
    badRequest("CSV_INVALID", "CSV contains an unterminated quoted cell");
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  if (!rows.length) badRequest("CSV_EMPTY", "CSV file has no header row");
  const headers = rows[0]!.map((header, index) =>
    header
      .replace(/^\uFEFF/, "")
      .trim()
      .toLowerCase()
      .replace(/[ -]+/g, "_"),
  );
  if (headers.some((header) => !header))
    badRequest("CSV_HEADER_INVALID", "CSV header names cannot be empty");
  if (new Set(headers).size !== headers.length)
    badRequest("CSV_HEADER_DUPLICATE", "CSV contains duplicate column names");
  if (headers.length > 64)
    badRequest("CSV_TOO_MANY_COLUMNS", "CSV supports at most 64 columns");
  return rows.slice(1, MAX_ROWS + 1).map((cells) => {
    const result: Record<string, unknown> = {};
    headers.forEach((header, index) => {
      result[header] = cells[index] ?? "";
    });
    return result;
  });
}

function parseRows(format: "csv" | "json", content: string): unknown[] {
  if (format === "csv") return parseCsv(content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    badRequest(
      "JSON_INVALID",
      "JSON import must contain a valid array of reel rows",
    );
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        "items" in parsed &&
        Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : null;
  if (!rows)
    badRequest(
      "JSON_ROWS_REQUIRED",
      "JSON import must be an array or an object with an items array",
    );
  if (rows.length < 1)
    badRequest("BATCH_EMPTY", "Import must include at least one row");
  if (rows.length > MAX_ROWS)
    badRequest(
      "BATCH_TOO_LARGE",
      `A batch can contain at most ${MAX_ROWS} rows`,
    );
  return rows;
}

function chooseTemplate(topic: string): {
  design: TemplateDesign;
  reason: string;
} {
  const normalized = topic.toLocaleLowerCase("en");
  const rule = [
    {
      match: /rain|midnight|night|storm/,
      slug: "midnight-rain",
      reason: "night or rain topic",
    },
    {
      match: /wisdom|lesson|learn|ancient/,
      slug: "ancient-wisdom",
      reason: "wisdom or lesson topic",
    },
    {
      match: /truth|reality|dark|hard fact/,
      slug: "dark-reality",
      reason: "reality or truth topic",
    },
    {
      match: /memory|memories|remember|nostalgia/,
      slug: "old-memories",
      reason: "memory topic",
    },
    {
      match: /love|heart|romance|relationship/,
      slug: "unspoken-love",
      reason: "love or relationship topic",
    },
  ].find((entry) => entry.match.test(normalized));
  const design = CATALOG.find(
    (item) => item.slug === (rule?.slug ?? "silent-diary"),
  )!;
  return { design, reason: rule?.reason ?? "general reflection topic" };
}

function normalizeDurations(input: BatchRow): BatchRow {
  const scenes = input.scenes.map((scene) => ({ ...scene }));
  const missing = scenes.filter(
    (scene) => scene.durationSeconds === undefined,
  ).length;
  const explicitTotal = scenes.reduce(
    (sum, scene) => sum + (scene.durationSeconds ?? 0),
    0,
  );
  const total = input.durationSeconds ?? (missing ? 15 : explicitTotal);
  if (missing && total - explicitTotal < missing * 0.5) {
    throw new Error(
      "durationSeconds leaves less than 0.5 seconds for each untimed scene",
    );
  }
  let left = total - explicitTotal;
  let missingLeft = missing;
  for (const scene of scenes) {
    if (scene.durationSeconds !== undefined) continue;
    const share =
      missingLeft === 1 ? left : Math.floor((left / missingLeft) * 2) / 2;
    scene.durationSeconds = Number(share.toFixed(3));
    left -= share;
    missingLeft -= 1;
  }
  const sum = scenes.reduce(
    (value, scene) => value + (scene.durationSeconds ?? 0),
    0,
  );
  if (sum < 5 || sum > 60)
    throw new Error("Scene durations must total between 5 and 60 seconds");
  return { ...input, scenes, durationSeconds: Number(sum.toFixed(3)) };
}

function validationErrors(error: ZodError): RowError[] {
  return error.issues.map((issue) => ({
    field: issue.path.join(".") || "row",
    message: issue.message,
  }));
}

function projectName(input: BatchRow, id: string): string {
  return `${id} ${input.topic}`.slice(0, 100);
}

@Injectable()
export class BatchDirectorService implements OnModuleInit {
  constructor(
    private readonly database: DatabaseService,
    private readonly projects: ProjectsService,
    private readonly queue: RenderQueueService,
    private readonly providers: ContentProvidersService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.database.batchItem.updateMany({
      where: { status: "PLANNING", renderJobId: null },
      data: {
        status: "FAILED",
        queuedFingerprint: null,
        errors: JSON.stringify([
          {
            field: "enqueue",
            message:
              "API restarted before this reel was queued; review and retry it.",
          },
        ]),
      },
    });
  }

  async preview(value: unknown) {
    const request = batchImportSchema.safeParse(value);
    if (!request.success)
      badRequest(
        "INVALID_BATCH_IMPORT",
        "Batch import request is invalid",
        request.error.issues,
      );
    const rawRows = parseRows(request.data.format, request.data.content);
    if (rawRows.length > MAX_ROWS)
      badRequest(
        "BATCH_TOO_LARGE",
        `A batch can contain at most ${MAX_ROWS} rows`,
      );
    const prepared = await this.prepareRows(rawRows);
    return {
      rows: prepared.map((row) => ({
        ...row,
        status: row.errors.length ? "INVALID" : "READY",
      })),
      validCount: prepared.filter((row) => !row.errors.length).length,
      invalidCount: prepared.filter((row) => row.errors.length).length,
      maxRows: MAX_ROWS,
    };
  }

  async create(value: unknown) {
    const request = batchImportSchema.safeParse(value);
    if (!request.success)
      badRequest(
        "INVALID_BATCH_IMPORT",
        "Batch import request is invalid",
        request.error.issues,
      );
    const rawRows = parseRows(request.data.format, request.data.content);
    if (rawRows.length > MAX_ROWS)
      badRequest(
        "BATCH_TOO_LARGE",
        `A batch can contain at most ${MAX_ROWS} rows`,
      );
    const rows = await this.prepareRows(rawRows);
    const batchId = randomUUID();
    await this.database.reelBatch.create({
      data: {
        id: batchId,
        name: request.data.name,
        profile: request.data.profile,
        status: "DRAFT",
        items: {
          create: rows.map((row) => ({
            id: randomUUID(),
            rowNumber: row.rowNumber,
            reelId: row.reelId,
            fingerprint: row.fingerprint,
            inputData: JSON.stringify(row.input),
            planData: row.plan ? JSON.stringify(row.plan) : null,
            errors: JSON.stringify(row.errors),
            status: row.errors.length ? "INVALID" : "READY",
          })),
        },
      },
    });
    return this.get(batchId);
  }

  async list() {
    const batches = await this.database.reelBatch.findMany({
      orderBy: { updatedAt: "desc" },
      take: 50,
      include: { _count: { select: { items: true } } },
    });
    return batches.map((batch) => ({
      id: batch.id,
      name: batch.name,
      status: batch.status,
      profile: batch.profile,
      rowCount: batch._count.items,
      createdAt: batch.createdAt.toISOString(),
      updatedAt: batch.updatedAt.toISOString(),
    }));
  }

  async get(idValue: string) {
    const id = this.parseBatchId(idValue);
    const batch = await this.loadBatch(id);
    const status = this.computeStatus(batch);
    if (status !== batch.status) {
      await this.database.reelBatch.update({ where: { id }, data: { status } });
      batch.status = status;
    }
    return this.serializeBatch(batch);
  }

  async updateItem(batchIdValue: string, reelIdValue: string, value: unknown) {
    const batchId = this.parseBatchId(batchIdValue);
    const reelIdParsed = batchReelIdSchema.safeParse(reelIdValue);
    if (!reelIdParsed.success)
      badRequest("INVALID_REEL_ID", "Reel ID is invalid");
    const batch = await this.database.reelBatch.findUnique({
      where: { id: batchId },
    });
    if (!batch) throw this.batchNotFound();
    const item = await this.database.batchItem.findFirst({
      where: { batchId, reelId: reelIdParsed.data },
    });
    if (!item) throw this.itemNotFound();
    if (item.renderJobId || item.status === "PLANNING")
      throw new ConflictException({
        code: "BATCH_ROW_LOCKED",
        message: "A queued reel can no longer be edited",
      });
    const raw = { ...(value as Record<string, unknown>), reelId: item.reelId };
    const prepared = await this.prepareRows([raw], item.rowNumber - 1, item.id);
    const row = prepared[0]!;
    const data: Prisma.BatchItemUpdateInput = {
      inputData: JSON.stringify(row.input),
      planData: row.plan ? JSON.stringify(row.plan) : null,
      fingerprint: row.fingerprint,
      status: row.errors.length ? "INVALID" : "READY",
      errors: JSON.stringify(row.errors),
      queuedFingerprint: null,
    };
    await this.database.batchItem.update({ where: { id: item.id }, data });
    return this.get(batchId);
  }

  async suggest(value: unknown) {
    const parsed = directorSuggestionSchema.safeParse(value);
    if (!parsed.success)
      badRequest(
        "INVALID_DIRECTOR_SUGGESTION",
        "AI scene suggestion request is invalid",
        parsed.error.issues,
      );
    const input = normalizeDurations(batchRowSchema.parse(parsed.data.row));
    const generated = await this.providers.generate({
      provider: parsed.data.provider,
      topic: input.topic,
      language: input.language,
    });
    const scenes = generated.content.scenes.map((scene, index) => ({
      ...scene,
      ...(input.scenes[index]?.assetId
        ? { assetId: input.scenes[index]!.assetId }
        : {}),
    }));
    const withScenes = batchRowSchema.parse({
      ...input,
      durationSeconds: undefined,
      scenes,
    });
    return {
      input: normalizeDurations({
        ...withScenes,
        hook: input.hook,
        caption: input.caption,
        hashtags: input.hashtags,
        templateSlug: input.templateSlug,
        reelId: input.reelId,
      }),
      provider: generated.provider,
      note: "AI scene suggestions are unreviewed. Review them, then save the row before enqueueing.",
    };
  }

  async enqueue(batchIdValue: string, value: unknown) {
    const batchId = this.parseBatchId(batchIdValue);
    const parsed = batchEnqueueSchema.safeParse(value);
    if (!parsed.success)
      badRequest(
        "INVALID_BATCH_SELECTION",
        "Choose one or more valid reel IDs",
        parsed.error.issues,
      );
    const requested = new Set(parsed.data.reelIds);
    if (requested.size !== parsed.data.reelIds.length)
      badRequest(
        "DUPLICATE_REEL_SELECTION",
        "A reel can only be selected once per batch enqueue request",
      );
    const batch = await this.loadBatch(batchId);
    const selected = batch.items.filter((item) => requested.has(item.reelId));
    if (selected.length !== requested.size)
      badRequest(
        "BATCH_REEL_NOT_FOUND",
        "One or more selected reel IDs do not belong to this batch",
      );
    const outcomes: Array<{ reelId: string; queued: boolean; error?: string }> =
      [];
    for (const item of selected) {
      if (item.status !== "READY" || item.renderJobId) {
        outcomes.push({
          reelId: item.reelId,
          queued: false,
          error:
            item.status === "INVALID"
              ? "Fix row validation errors before queueing"
              : "Reel is already queued or is not ready",
        });
        continue;
      }
      let claimed = false;
      try {
        await this.database.batchItem.update({
          where: { id: item.id },
          data: {
            status: "PLANNING",
            errors: "[]",
            queuedFingerprint: item.fingerprint,
          },
        });
        claimed = true;
      } catch (error) {
        if (this.isUniqueViolation(error)) {
          const message =
            "This content was already queued in another batch; change its content to make a new reel";
          await this.database.batchItem.update({
            where: { id: item.id },
            data: {
              status: "INVALID",
              errors: JSON.stringify([{ field: "row", message }]),
            },
          });
          outcomes.push({ reelId: item.reelId, queued: false, error: message });
          continue;
        }
        throw error;
      }
      try {
        const input = JSON.parse(item.inputData) as BatchRow;
        const plan = JSON.parse(item.planData ?? "{}") as DirectorPlan;
        const sceneAssets = input.scenes
          .map((scene) => scene.assetId)
          .filter((assetId): assetId is string => Boolean(assetId));
        const assets = sceneAssets.length
          ? await this.database.asset.findMany({
              where: { id: { in: [...new Set(sceneAssets)] } },
            })
          : [];
        const assetKinds = new Map(
          assets.map((asset) => [asset.id, asset.kind]),
        );
        const design = CATALOG.find(
          (candidate) => candidate.slug === plan.templateSlug,
        );
        if (!design)
          throw new Error("Selected template is no longer available");
        const project = await this.projects.createFromTemplate(
          projectName(input, item.reelId),
          (projectId) =>
            this.buildManifest(projectId, input, plan, design, assetKinds),
        );
        const versionId = project.latestVersion?.id;
        if (!versionId)
          throw new Error("Director project snapshot was not created");
        const job = await this.queue.create({
          projectVersionId: versionId,
          profile: batch.profile,
        });
        await this.database.batchItem.update({
          where: { id: item.id },
          data: {
            status: "QUEUED",
            projectId: project.id,
            projectVersionId: versionId,
            renderJobId: job.id,
          },
        });
        outcomes.push({ reelId: item.reelId, queued: true });
      } catch (error) {
        const message = this.errorMessage(
          error,
          "Could not create the project and render job",
        );
        if (claimed) {
          await this.database.batchItem.update({
            where: { id: item.id },
            data: {
              status: "FAILED",
              queuedFingerprint: null,
              errors: JSON.stringify([{ field: "enqueue", message }]),
            },
          });
        }
        outcomes.push({ reelId: item.reelId, queued: false, error: message });
      }
    }
    return { outcomes, batch: await this.get(batchId) };
  }

  async cancel(batchIdValue: string) {
    const batchId = this.parseBatchId(batchIdValue);
    const batch = await this.loadBatch(batchId);
    if (batch.status === "COMPLETED" || batch.status === "CANCELLED")
      throw new ConflictException({
        code: "BATCH_NOT_CANCELLABLE",
        message: "This batch is already finished",
      });
    for (const item of batch.items) {
      const job = item.renderJob;
      if (
        job &&
        ["QUEUED", "PREPARING", "RENDERING", "VALIDATING"].includes(job.status)
      )
        await this.queue.cancel(job.id);
    }
    await this.database.reelBatch.update({
      where: { id: batchId },
      data: { status: "CANCELLED" },
    });
    return this.get(batchId);
  }

  async retry(batchIdValue: string) {
    const batchId = this.parseBatchId(batchIdValue);
    const batch = await this.loadBatch(batchId);
    const outcomes: Array<{
      reelId: string;
      retried: boolean;
      error?: string;
    }> = [];
    for (const item of batch.items) {
      if (!item.renderJob || item.renderJob.status !== "FAILED") continue;
      try {
        await this.queue.retry(item.renderJob.id);
        outcomes.push({ reelId: item.reelId, retried: true });
      } catch (error) {
        outcomes.push({
          reelId: item.reelId,
          retried: false,
          error: this.errorMessage(error, "Render job could not be retried"),
        });
      }
    }
    if (!outcomes.length)
      throw new ConflictException({
        code: "BATCH_NO_FAILED_JOBS",
        message: "This batch has no failed render jobs to retry",
      });
    await this.database.reelBatch.update({
      where: { id: batchId },
      data: { status: "QUEUED" },
    });
    return { outcomes, batch: await this.get(batchId) };
  }

  async captions(batchIdValue: string, reelIdValue: string) {
    const batchId = this.parseBatchId(batchIdValue);
    const validReelId = batchReelIdSchema.safeParse(reelIdValue);
    if (!validReelId.success)
      badRequest("INVALID_REEL_ID", "Reel ID is invalid");
    const item = await this.database.batchItem.findFirst({
      where: { batchId, reelId: validReelId.data },
      include: { renderJob: { include: { export: true } } },
    });
    if (!item) throw this.itemNotFound();
    if (item.renderJob?.status !== "COMPLETED" || !item.renderJob.export)
      throw new ConflictException({
        code: "CAPTIONS_NOT_EXPORTED",
        message:
          "Captions are available after this reel has rendered successfully",
      });
    const plan = JSON.parse(item.planData ?? "{}") as DirectorPlan;
    const content = this.makeSrt(plan.scenes);
    return {
      reelId: item.reelId,
      fileName: this.captionFileName(item.reelId),
      content,
    };
  }

  private async prepareRows(
    rawRows: unknown[],
    rowOffset = 0,
    excludeItemId?: string,
  ): Promise<PreparedRow[]> {
    const prepared: PreparedRow[] = rawRows.map((raw, index) => {
      let normalized: ReturnType<typeof normalizeRow>;
      const errors: RowError[] = [];
      try {
        normalized = normalizeRow(raw);
      } catch (error) {
        normalized = {
          input:
            raw && typeof raw === "object" && !Array.isArray(raw)
              ? (raw as Record<string, unknown>)
              : {},
          unknownFields: [],
        };
        errors.push({
          field: "row",
          message:
            error instanceof Error
              ? error.message
              : "Row contains invalid values",
        });
      }
      errors.push(
        ...normalized.unknownFields.map((field) => ({
          field,
          message: "Unknown field or CSV column",
        })),
      );
      const parsed = batchRowSchema.safeParse(normalized.input);
      let value: BatchRow | undefined;
      if (!parsed.success) errors.push(...validationErrors(parsed.error));
      else {
        try {
          value = normalizeDurations(parsed.data);
        } catch (error) {
          errors.push({
            field: "durationSeconds",
            message:
              error instanceof Error
                ? error.message
                : "Scene timing is invalid",
          });
        }
      }
      const reelIdValue = value?.reelId;
      const outputId =
        reelIdValue && batchReelIdSchema.safeParse(reelIdValue).success
          ? reelIdValue
          : reelId();
      let fingerprintValue: string;
      if (value) {
        const { reelId: _ignored, ...fingerprintRow } = value;
        fingerprintValue = fingerprint(fingerprintRow);
      } else fingerprintValue = fingerprint(normalized.input);
      let plan: DirectorPlan | null = null;
      if (value) {
        const chosen = value.templateSlug
          ? {
              design: CATALOG.find(
                (design) => design.slug === value!.templateSlug,
              )!,
              reason: "template selected in source row",
            }
          : chooseTemplate(value.topic);
        plan = this.makePlan(value, chosen.design, chosen.reason);
      }
      return {
        rowNumber: rowOffset + index + 1,
        reelId: outputId,
        input: value ? { ...value, reelId: outputId } : normalized.input,
        fingerprint: fingerprintValue,
        errors,
        plan,
      };
    });
    const validAssets = new Set<string>();
    for (const row of prepared) {
      if (!row.plan) continue;
      const input = row.input as unknown as BatchRow;
      if (input.fontAssetId) validAssets.add(input.fontAssetId);
      for (const scene of input.scenes)
        if (scene.assetId) validAssets.add(scene.assetId);
    }
    const assetRows = validAssets.size
      ? await this.database.asset.findMany({
          where: { id: { in: [...validAssets] } },
        })
      : [];
    const assets = new Map(assetRows.map((asset) => [asset.id, asset.kind]));
    for (const row of prepared) {
      if (!row.plan) continue;
      const input = row.input as unknown as BatchRow;
      input.scenes.forEach((scene, sceneIndex) => {
        if (!scene.assetId) return;
        const kind = assets.get(scene.assetId);
        if (!kind)
          row.errors.push({
            field: `scenes.${sceneIndex}.assetId`,
            message: `Local asset ${scene.assetId} was not found`,
          });
        else if (kind !== "image" && kind !== "video")
          row.errors.push({
            field: `scenes.${sceneIndex}.assetId`,
            message:
              "Scene visuals must reference a local image or video asset",
          });
      });
      if (input.fontAssetId && assets.get(input.fontAssetId) !== "font") {
        row.errors.push({
          field: "fontAssetId",
          message: "Font selection must reference an imported local font asset",
        });
      }
    }
    const seenIds = new Map<string, PreparedRow>();
    for (const row of prepared) {
      const prior = seenIds.get(row.reelId);
      if (prior) {
        row.errors.push({
          field: "reelId",
          message: `Duplicate reel ID in this import (row ${prior.rowNumber})`,
        });
        row.reelId = reelId();
      } else seenIds.set(row.reelId, row);
    }
    const ids = prepared.map((row) => row.reelId);
    const existingIds = await this.database.batchItem.findMany({
      where: {
        reelId: { in: ids },
        ...(excludeItemId ? { id: { not: excludeItemId } } : {}),
      },
      select: { reelId: true },
    });
    const existingIdSet = new Set(existingIds.map((row) => row.reelId));
    for (const row of prepared) {
      if (existingIdSet.has(row.reelId)) {
        row.errors.push({
          field: "reelId",
          message: "This reel ID is already present in a saved batch",
        });
        row.reelId = reelId();
        if (row.input.reelId) row.input = { ...row.input, reelId: row.reelId };
      }
    }
    const seenFingerprints = new Map<string, PreparedRow>();
    for (const row of prepared) {
      const prior = seenFingerprints.get(row.fingerprint);
      if (prior)
        row.errors.push({
          field: "row",
          message: `Duplicate content in this import (row ${prior.rowNumber})`,
        });
      else seenFingerprints.set(row.fingerprint, row);
    }
    const existingFingerprints = await this.database.batchItem.findMany({
      where: {
        fingerprint: {
          in: [...new Set(prepared.map((row) => row.fingerprint))],
        },
        queuedFingerprint: { not: null },
        ...(excludeItemId ? { id: { not: excludeItemId } } : {}),
      },
      select: { fingerprint: true, reelId: true },
    });
    const queued = new Map(
      existingFingerprints.map((row) => [row.fingerprint, row.reelId]),
    );
    for (const row of prepared) {
      const prior = queued.get(row.fingerprint);
      if (prior)
        row.errors.push({
          field: "row",
          message: `Duplicate content is already queued as ${prior}`,
        });
    }
    return prepared;
  }

  private makePlan(
    input: BatchRow,
    design: TemplateDesign,
    reason: string,
  ): DirectorPlan {
    let frame = 0;
    const scenes: ScenePlan[] = input.scenes.map((scene) => {
      const durationFrames = Math.max(
        15,
        Math.round((scene.durationSeconds ?? 0) * FPS),
      );
      const planned = { ...scene, startFrame: frame, durationFrames };
      frame += durationFrames;
      return planned;
    });
    return {
      templateSlug: design.slug,
      totalFrames: frame,
      scenes,
      directorNotes: [
        `Selected ${design.name} because of the ${reason}.`,
        `Distributed ${frame} frames at ${FPS} fps across ${scenes.length} scene${scenes.length === 1 ? "" : "s"}.`,
        "Visual assets remain scene-specific; scenes without a selected asset use the template background.",
      ],
    };
  }

  private buildManifest(
    projectId: string,
    input: BatchRow,
    plan: DirectorPlan,
    design: TemplateDesign,
    assetKinds: Map<string, string>,
  ) {
    const tracks: Array<Record<string, unknown>> = [];
    for (const scene of plan.scenes) {
      if (scene.assetId) {
        const kind = assetKinds.get(scene.assetId);
        if (!kind || !["image", "video"].includes(kind))
          throw new Error(`Scene asset ${scene.assetId} is unavailable`);
        tracks.push({
          id: randomUUID(),
          type: kind,
          zIndex: tracks.length,
          startFrame: scene.startFrame,
          durationFrames: scene.durationFrames,
          assetId: scene.assetId,
          sourceStartFrame: 0,
          fit: "cover",
          transform: { x: 0, y: 0, scale: 1, rotation: 0 },
          effects: [{ type: design.visualEffect, amount: 0.3 }],
        });
      }
    }
    tracks.push({
      id: randomUUID(),
      type: "text",
      zIndex: tracks.length,
      startFrame: 0,
      durationFrames: Math.min(plan.totalFrames, FPS * 3),
      content: input.hook,
      fontAssetId: input.fontAssetId ?? null,
      fontSize: 42,
      color: "#ffffff",
      alignment: "center",
      position: { x: 0.5, y: 0.37 },
      maxWidth: 0.86,
      animation: design.animation,
    });
    for (const scene of plan.scenes) {
      tracks.push({
        id: randomUUID(),
        type: "text",
        zIndex: tracks.length,
        startFrame: scene.startFrame,
        durationFrames: scene.durationFrames,
        content: scene.text,
        fontAssetId: input.fontAssetId ?? null,
        fontSize: 28,
        color: "#ffffff",
        alignment: "center",
        position: { x: 0.5, y: 0.67 },
        maxWidth: 0.84,
        animation: "fade-in",
        caption: true,
      });
    }
    return {
      schemaVersion: 2,
      projectId,
      composition: {
        width: 360,
        height: 640,
        fps: FPS,
        durationFrames: plan.totalFrames,
        backgroundColor: design.background,
      },
      tracks,
      export: {
        format: "mp4",
        videoCodec: "libx264",
        pixelFormat: "yuv420p",
        faststart: true,
      },
    };
  }

  private async loadBatch(id: string): Promise<BatchWithItems> {
    const batch = await this.database.reelBatch.findUnique({
      where: { id },
      include: {
        items: {
          orderBy: { rowNumber: "asc" },
          include: { renderJob: { include: { export: true } } },
        },
      },
    });
    if (!batch) throw this.batchNotFound();
    return batch;
  }

  private computeStatus(batch: BatchWithItems): string {
    if (batch.status === "CANCELLED") return "CANCELLED";
    const jobs = batch.items
      .map((item) => item.renderJob)
      .filter((job) => job !== null);
    if (!jobs.length) return "DRAFT";
    const active = jobs.filter((job) =>
      ["QUEUED", "PREPARING", "RENDERING", "VALIDATING"].includes(job.status),
    );
    if (active.length)
      return active.every((job) => job.status === "QUEUED")
        ? "QUEUED"
        : "RUNNING";
    const completed = jobs.filter((job) => job.status === "COMPLETED").length;
    const failed = jobs.filter((job) => job.status === "FAILED").length;
    const cancelled = jobs.filter((job) => job.status === "CANCELLED").length;
    if (completed === jobs.length) return "COMPLETED";
    if (cancelled === jobs.length) return "CANCELLED";
    if (failed === jobs.length) return "FAILED";
    return "PARTIAL";
  }

  private serializeBatch(batch: BatchWithItems) {
    return {
      id: batch.id,
      name: batch.name,
      profile: batch.profile,
      status: this.computeStatus(batch),
      createdAt: batch.createdAt.toISOString(),
      updatedAt: batch.updatedAt.toISOString(),
      counts: {
        total: batch.items.length,
        ready: batch.items.filter(
          (item) => item.status === "READY" && !item.renderJob,
        ).length,
        invalid: batch.items.filter((item) => item.status === "INVALID").length,
        queued: batch.items.filter(
          (item) =>
            item.renderJob &&
            ["QUEUED", "PREPARING", "RENDERING", "VALIDATING"].includes(
              item.renderJob.status,
            ),
        ).length,
        completed: batch.items.filter(
          (item) => item.renderJob?.status === "COMPLETED",
        ).length,
        failed: batch.items.filter(
          (item) =>
            item.renderJob?.status === "FAILED" || item.status === "FAILED",
        ).length,
        cancelled: batch.items.filter(
          (item) => item.renderJob?.status === "CANCELLED",
        ).length,
      },
      items: batch.items.map((item) => {
        const input = JSON.parse(item.inputData) as Record<string, unknown>;
        const plan = item.planData
          ? (JSON.parse(item.planData) as DirectorPlan)
          : null;
        const errors = JSON.parse(item.errors) as RowError[];
        const job = item.renderJob;
        const exportRecord = job?.export;
        return {
          id: item.id,
          rowNumber: item.rowNumber,
          reelId: item.reelId,
          status: job?.status ?? item.status,
          input,
          plan,
          errors: job?.errorCode
            ? [{ field: "render", message: job.errorMessage ?? job.errorCode }]
            : errors,
          projectId: item.projectId,
          renderJobId: item.renderJobId,
          progress: job?.progress ?? 0,
          export: exportRecord
            ? {
                id: exportRecord.id,
                checksum: exportRecord.checksum,
                sizeBytes: exportRecord.sizeBytes,
                metadata: JSON.parse(exportRecord.metadata) as unknown,
                downloadUrl: `/api/v1/render-jobs/${job!.id}/export`,
                reelId: item.reelId,
                captionFileName: this.captionFileName(item.reelId),
                captionsDownloadUrl: `/api/v1/batches/${batch.id}/items/${item.reelId}/captions`,
              }
            : null,
        };
      }),
    };
  }

  private makeSrt(scenes: ScenePlan[]): string {
    const timestamp = (frame: number) => {
      const millis = Math.round((frame / FPS) * 1000);
      const hours = Math.floor(millis / 3_600_000);
      const minutes = Math.floor((millis % 3_600_000) / 60_000);
      const seconds = Math.floor((millis % 60_000) / 1000);
      const remainder = millis % 1000;
      return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(remainder).padStart(3, "0")}`;
    };
    return (
      scenes
        .map(
          (scene, index) =>
            `${index + 1}\r\n${timestamp(scene.startFrame)} --> ${timestamp(scene.startFrame + scene.durationFrames)}\r\n${scene.text.replace(/\s+/g, " ").trim()}`,
        )
        .join("\r\n\r\n") + "\r\n"
    );
  }

  private captionFileName(id: string) {
    return `reel-${id}-captions.srt`;
  }
  private parseBatchId(value: string) {
    const parsed = batchIdSchema.safeParse(value);
    if (!parsed.success)
      badRequest("INVALID_BATCH_ID", "Batch ID must be a UUID");
    return parsed.data;
  }
  private batchNotFound() {
    return new NotFoundException({
      code: "BATCH_NOT_FOUND",
      message: "Batch was not found",
    });
  }
  private itemNotFound() {
    return new NotFoundException({
      code: "BATCH_REEL_NOT_FOUND",
      message: "Reel was not found in this batch",
    });
  }
  private isUniqueViolation(error: unknown) {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    );
  }
  private errorMessage(error: unknown, fallback: string) {
    if (error instanceof Error && error.message)
      return error.message.slice(0, 500);
    return fallback;
  }
}
