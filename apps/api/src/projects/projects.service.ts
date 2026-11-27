import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { DatabaseService } from "../database.service";
import {
  projectCreateSchema,
  projectIdSchema,
  projectUpdateSchema,
} from "./project.schemas";

type Manifest = Record<string, unknown> & {
  projectId: string;
  tracks: Array<Record<string, unknown>>;
};

const manifestValidator = new Ajv2020({
  allErrors: true,
  strict: true,
  strictRequired: false,
});
addFormats(manifestValidator);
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
const validateV1 = manifestValidator.compile(manifestSchema);
const validateV2 = manifestValidator.compile(manifestV2Schema);

function requestError(message: string, details?: unknown): BadRequestException {
  return new BadRequestException({
    code: "INVALID_REQUEST",
    message,
    ...(details === undefined ? {} : { details }),
  });
}

function parseId(value: string): string {
  const result = projectIdSchema.safeParse(value);
  if (!result.success) throw requestError("A valid project UUID is required");
  return result.data;
}

function defaultManifest(projectId: string): Manifest {
  return {
    schemaVersion: 1,
    projectId,
    composition: { width: 360, height: 640, fps: 30, durationFrames: 450 },
    tracks: [],
    export: {
      format: "mp4",
      videoCodec: "libx264",
      pixelFormat: "yuv420p",
      faststart: true,
    },
  };
}

function assetReferences(manifest: Manifest): Map<string, string> {
  const references = new Map<string, string>();
  const addReference = (id: string, kind: string) => {
    const previous = references.get(id);
    if (previous && previous !== kind) {
      throw requestError(
        "The same asset cannot be used as different media kinds",
        { assetId: id },
      );
    }
    references.set(id, kind);
  };
  for (const track of manifest.tracks) {
    if (
      track.type === "video" ||
      track.type === "image" ||
      track.type === "audio"
    ) {
      const id = track.assetId;
      if (typeof id !== "string")
        throw requestError("Every media track must reference an asset UUID");
      addReference(id, track.type);
    }
    if (track.type === "text" && typeof track.fontAssetId === "string") {
      addReference(track.fontAssetId, "font");
    }
  }
  return references;
}

function validateManifest(value: unknown, projectId: string): Manifest {
  const version =
    value && typeof value === "object" && "schemaVersion" in value
      ? value.schemaVersion
      : undefined;
  const validator = version === 2 ? validateV2 : validateV1;
  if (!validator(value)) {
    const errors = (validator.errors ?? []).map(
      (error) =>
        `${error.instancePath || "/"} ${error.message ?? "is invalid"}`,
    );
    throw requestError("Project manifest is invalid", errors);
  }
  const manifest = value as Manifest;
  if (manifest.projectId !== projectId)
    throw requestError("Manifest projectId must match the requested project");
  const references = assetReferences(manifest);
  for (const id of references.keys()) {
    if (!projectIdSchema.safeParse(id).success)
      throw requestError("Manifest contains an invalid asset UUID");
  }
  return manifest;
}

@Injectable()
export class ProjectsService {
  constructor(private readonly database: DatabaseService) {}

  async createFromTemplate(
    name: string,
    build: (projectId: string) => unknown,
  ) {
    const parsed = projectCreateSchema.safeParse({ name });
    if (!parsed.success)
      throw requestError("Project name must contain 1 to 100 characters");
    const projectId = randomUUID();
    const manifest = validateManifest(build(projectId), projectId);
    const references = assetReferences(manifest);
    return this.database.$transaction(async (transaction) => {
      const ids = [...references.keys()];
      const assets = ids.length
        ? await transaction.asset.findMany({ where: { id: { in: ids } } })
        : [];
      if (
        assets.length !== ids.length ||
        assets.some((asset) => references.get(asset.id) !== asset.kind)
      )
        throw requestError("Template references a missing or mismatched asset");
      const project = await transaction.project.create({
        data: {
          id: projectId,
          name: parsed.data.name,
          versions: {
            create: {
              version: 1,
              manifest: JSON.stringify(manifest),
              assetUsages: {
                create: ids.map((assetId) => ({
                  asset: { connect: { id: assetId } },
                })),
              },
            },
          },
        },
        include: { versions: { orderBy: { version: "desc" }, take: 1 } },
      });
      return this.serializeProject(project);
    });
  }

  async create(value: unknown) {
    const parsed = projectCreateSchema.safeParse(value);
    if (!parsed.success)
      throw requestError(
        "Project name must contain 1 to 100 characters",
        parsed.error.issues,
      );
    const id = randomUUID();
    const manifest = defaultManifest(id);
    const project = await this.database.project.create({
      data: {
        id,
        name: parsed.data.name,
        versions: {
          create: { version: 1, manifest: JSON.stringify(manifest) },
        },
      },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    return this.serializeProject(project);
  }

  async list(page: number, pageSize: number, search?: string) {
    const where: Prisma.ProjectWhereInput = search
      ? { name: { contains: search } }
      : {};
    const [items, total] = await this.database.$transaction([
      this.database.project.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { versions: { orderBy: { version: "desc" }, take: 1 } },
      }),
      this.database.project.count({ where }),
    ]);
    return {
      items: items.map((item) => this.serializeProject(item)),
      total,
      page,
      pageSize,
    };
  }

  async get(projectIdValue: string) {
    const projectId = parseId(projectIdValue);
    const project = await this.database.project.findUnique({
      where: { id: projectId },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    if (!project)
      throw new NotFoundException({
        code: "PROJECT_NOT_FOUND",
        message: "Project was not found",
      });
    return this.serializeProject(project);
  }

  async update(projectIdValue: string, value: unknown) {
    const projectId = parseId(projectIdValue);
    const parsed = projectUpdateSchema.safeParse(value);
    if (!parsed.success)
      throw requestError(
        "Project name must contain 1 to 100 characters",
        parsed.error.issues,
      );
    try {
      const project = await this.database.project.update({
        where: { id: projectId },
        data: { name: parsed.data.name },
        include: { versions: { orderBy: { version: "desc" }, take: 1 } },
      });
      return this.serializeProject(project);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025"
      ) {
        throw new NotFoundException({
          code: "PROJECT_NOT_FOUND",
          message: "Project was not found",
        });
      }
      throw error;
    }
  }

  async remove(projectIdValue: string) {
    const projectId = parseId(projectIdValue);
    try {
      await this.database.project.delete({ where: { id: projectId } });
      return { deleted: true, id: projectId };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025"
      ) {
        throw new NotFoundException({
          code: "PROJECT_NOT_FOUND",
          message: "Project was not found",
        });
      }
      throw error;
    }
  }

  async listVersions(projectIdValue: string, page: number, pageSize: number) {
    const projectId = parseId(projectIdValue);
    const project = await this.database.project.findUnique({
      where: { id: projectId },
      select: { id: true },
    });
    if (!project)
      throw new NotFoundException({
        code: "PROJECT_NOT_FOUND",
        message: "Project was not found",
      });
    const [rows, total] = await this.database.$transaction([
      this.database.projectVersion.findMany({
        where: { projectId },
        orderBy: { version: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.database.projectVersion.count({ where: { projectId } }),
    ]);
    return {
      items: rows.map((row) => this.serializeVersion(row)),
      total,
      page,
      pageSize,
    };
  }

  async createVersion(projectIdValue: string, value: unknown) {
    const projectId = parseId(projectIdValue);
    const body = z
      .object({
        manifest: z.unknown(),
        expectedLatestVersion: z.number().int().min(1).optional(),
      })
      .strict()
      .safeParse(value);
    if (!body.success)
      throw requestError("A manifest is required", body.error.issues);
    const manifest = validateManifest(body.data.manifest, projectId);
    const references = assetReferences(manifest);
    return this.database.$transaction(async (transaction) => {
      const project = await transaction.project.findUnique({
        where: { id: projectId },
        select: { id: true },
      });
      if (!project)
        throw new NotFoundException({
          code: "PROJECT_NOT_FOUND",
          message: "Project was not found",
        });
      const ids = [...references.keys()];
      const assets = ids.length
        ? await transaction.asset.findMany({ where: { id: { in: ids } } })
        : [];
      if (assets.length !== ids.length) {
        const found = new Set(assets.map((asset) => asset.id));
        const missing = ids.filter((id) => !found.has(id));
        throw requestError(
          "Manifest references assets that are not in the library",
          { missingAssetIds: missing },
        );
      }
      const wrongKind = assets.filter(
        (asset) => references.get(asset.id) !== asset.kind,
      );
      if (wrongKind.length) {
        throw requestError(
          "Manifest asset kind does not match the referenced track",
          {
            assetIds: wrongKind.map((asset) => asset.id),
          },
        );
      }
      const latest = await transaction.projectVersion.findFirst({
        where: { projectId },
        orderBy: { version: "desc" },
      });
      if (
        body.data.expectedLatestVersion !== undefined &&
        body.data.expectedLatestVersion !== (latest?.version ?? 0)
      ) {
        throw new ConflictException({
          code: "PROJECT_VERSION_CONFLICT",
          message: "A newer project version has been saved",
          details: { latestVersion: latest?.version ?? 0 },
        });
      }
      const version = (latest?.version ?? 0) + 1;
      const snapshot = await transaction.projectVersion.create({
        data: {
          projectId,
          version,
          manifest: JSON.stringify(manifest),
          assetUsages: {
            create: ids.map((assetId) => ({
              asset: { connect: { id: assetId } },
            })),
          },
        },
      });
      await transaction.project.update({
        where: { id: projectId },
        data: { updatedAt: new Date() },
      });
      return this.serializeVersion(snapshot);
    });
  }

  private serializeProject(project: {
    id: string;
    name: string;
    createdAt: Date;
    updatedAt: Date;
    versions: Array<{
      id: string;
      projectId: string;
      version: number;
      manifest: string;
      createdAt: Date;
    }>;
  }) {
    const latestVersion = project.versions[0];
    return {
      id: project.id,
      name: project.name,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
      latestVersion: latestVersion
        ? this.serializeVersion(latestVersion)
        : null,
    };
  }

  private serializeVersion(version: {
    id: string;
    projectId: string;
    version: number;
    manifest: string;
    createdAt: Date;
  }) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(version.manifest) as unknown;
    } catch {
      throw new ConflictException({
        code: "SNAPSHOT_CORRUPT",
        message: "Stored project snapshot is invalid",
      });
    }
    return {
      id: version.id,
      projectId: version.projectId,
      version: version.version,
      manifest,
      createdAt: version.createdAt.toISOString(),
    };
  }
}
