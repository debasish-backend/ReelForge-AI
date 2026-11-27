import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DatabaseService } from "../database.service";
import { ProjectsService } from "../projects/projects.service";
import { CATALOG, type TemplateDesign } from "./catalog";

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const brandSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    primaryColor: color,
    accentColor: color,
    fontAssetId: z.string().uuid().nullable(),
    watermarkText: z.string().trim().max(80).nullable(),
    watermarkEnabled: z.boolean(),
  })
  .strict();
const instantiateSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(120),
    subtitle: z.string().trim().min(1).max(160),
    visualAssetId: z.string().uuid().nullable().optional(),
    brandProfileId: z.string().uuid().nullable().optional(),
    templateVersion: z.number().int().min(1),
  })
  .strict();
function invalid(message: string): BadRequestException {
  return new BadRequestException({ code: "INVALID_REQUEST", message });
}

@Injectable()
export class TemplatesService implements OnModuleInit {
  constructor(
    private readonly database: DatabaseService,
    private readonly projects: ProjectsService,
  ) {}

  async onModuleInit() {
    for (const design of CATALOG) {
      await this.database.template.upsert({
        where: { slug: design.slug },
        create: {
          slug: design.slug,
          name: design.name,
          version: 1,
          variables: JSON.stringify([
            "title",
            "subtitle",
            "visualAssetId",
            "brandProfileId",
          ]),
          design: JSON.stringify(design),
        },
        update: {},
      });
    }
  }

  async list() {
    return this.database.template
      .findMany({ orderBy: { name: "asc" } })
      .then((rows) =>
        rows.map((row) => ({
          slug: row.slug,
          name: row.name,
          version: row.version,
          variables: JSON.parse(row.variables) as string[],
          design: JSON.parse(row.design) as TemplateDesign,
        })),
      );
  }

  async instantiate(slug: string, value: unknown) {
    const row = await this.database.template.findUnique({ where: { slug } });
    if (!row)
      throw new NotFoundException({
        code: "TEMPLATE_NOT_FOUND",
        message: "Template was not found",
      });
    const parsed = instantiateSchema.safeParse(value);
    if (!parsed.success) throw invalid("Template variables are invalid");
    const input = parsed.data;
    if (input.templateVersion !== row.version)
      throw invalid("Template version has changed; reload the catalog");
    const design = JSON.parse(row.design) as TemplateDesign;
    const profile = input.brandProfileId
      ? await this.database.brandProfile.findUnique({
          where: { id: input.brandProfileId },
        })
      : null;
    if (input.brandProfileId && !profile)
      throw invalid("Brand profile was not found");
    const visual = input.visualAssetId
      ? await this.database.asset.findUnique({
          where: { id: input.visualAssetId },
        })
      : null;
    if (
      input.visualAssetId &&
      (!visual || !["image", "video"].includes(visual.kind))
    )
      throw invalid("Choose a local image or video asset");
    const font = profile?.fontAssetId
      ? await this.database.asset.findUnique({
          where: { id: profile.fontAssetId },
        })
      : null;
    if (profile?.fontAssetId && font?.kind !== "font")
      throw invalid("Brand font asset is unavailable");
    const textColor = profile?.primaryColor ?? "#ffffff";
    const accent = profile?.accentColor ?? design.accent;
    const fontAssetId = profile?.fontAssetId ?? null;
    return this.projects.createFromTemplate(input.name, (projectId) => {
      const tracks: Record<string, unknown>[] = [];
      if (visual)
        tracks.push({
          id: randomUUID(),
          type: visual.kind,
          zIndex: tracks.length,
          startFrame: 0,
          durationFrames: 450,
          assetId: visual.id,
          sourceStartFrame: 0,
          fit: "cover",
          transform: { x: 0, y: 0, scale: 1, rotation: 0 },
          effects: [{ type: design.visualEffect, amount: 0.55 }],
        });
      tracks.push({
        id: randomUUID(),
        type: "text",
        zIndex: tracks.length,
        startFrame: 20,
        durationFrames: 290,
        content: input.title,
        fontAssetId,
        fontSize: 52,
        color: textColor,
        alignment: "center",
        position: { x: 0.5, y: 0.4 },
        maxWidth: 0.84,
        animation: design.animation,
      });
      tracks.push({
        id: randomUUID(),
        type: "text",
        zIndex: tracks.length,
        startFrame: 195,
        durationFrames: 210,
        content: input.subtitle,
        fontAssetId,
        fontSize: 27,
        color: accent,
        alignment: "center",
        position: { x: 0.5, y: 0.68 },
        maxWidth: 0.8,
        animation: "fade-in",
      });
      if (profile?.watermarkEnabled && profile.watermarkText)
        tracks.push({
          id: randomUUID(),
          type: "text",
          zIndex: tracks.length,
          startFrame: 0,
          durationFrames: 450,
          content: profile.watermarkText,
          fontAssetId,
          fontSize: 14,
          color: accent,
          alignment: "right",
          position: { x: 0.9, y: 0.84 },
          maxWidth: 0.45,
          animation: "none",
        });
      return {
        schemaVersion: 2,
        projectId,
        composition: {
          width: 360,
          height: 640,
          fps: 30,
          durationFrames: 450,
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
    });
  }

  listBrands() {
    return this.database.brandProfile.findMany({
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
  }

  async saveBrand(value: unknown, id?: string) {
    const parsed = brandSchema.safeParse(value);
    if (!parsed.success) throw invalid("Brand profile fields are invalid");
    const data = parsed.data;
    if (data.fontAssetId) {
      const font = await this.database.asset.findUnique({
        where: { id: data.fontAssetId },
      });
      if (font?.kind !== "font")
        throw invalid("Brand font must be a local font asset");
    }
    if (!id) return this.database.brandProfile.create({ data });
    if (!z.string().uuid().safeParse(id).success)
      throw invalid("Brand profile ID is invalid");
    const existing = await this.database.brandProfile.findUnique({
      where: { id },
    });
    if (!existing)
      throw new NotFoundException({
        code: "BRAND_NOT_FOUND",
        message: "Brand profile was not found",
      });
    return this.database.brandProfile.update({
      where: { id },
      data: { ...data, version: { increment: 1 } },
    });
  }

  async removeBrand(id: string) {
    if (!z.string().uuid().safeParse(id).success)
      throw invalid("Brand profile ID is invalid");
    const existing = await this.database.brandProfile.findUnique({
      where: { id },
    });
    if (!existing)
      throw new NotFoundException({
        code: "BRAND_NOT_FOUND",
        message: "Brand profile was not found",
      });
    await this.database.brandProfile.delete({ where: { id } });
    return { deleted: true, id };
  }
}
