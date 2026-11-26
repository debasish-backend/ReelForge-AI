import { z } from "zod";

export const assetKindSchema = z.enum(["video", "image", "audio", "font"]);
export const assetIdSchema = z.string().uuid();
export const assetUpdateSchema = z
  .object({
    displayName: z.string().trim().min(1).max(255).optional(),
    license: z.string().trim().max(500).nullable().optional(),
    source: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one asset field is required",
  );
export const assetPageSchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(24),
    kind: assetKindSchema.optional(),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export type AssetKind = z.infer<typeof assetKindSchema>;

export const ASSET_LIMITS: Record<AssetKind, number> = {
  video: 512 * 1024 * 1024,
  image: 100 * 1024 * 1024,
  audio: 512 * 1024 * 1024,
  font: 20 * 1024 * 1024,
};

export const ASSET_EXTENSIONS: Record<AssetKind, readonly string[]> = {
  video: [".mp4", ".mov", ".m4v", ".webm", ".mkv"],
  image: [".jpg", ".jpeg", ".png", ".webp"],
  audio: [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"],
  font: [".ttf", ".otf"],
};
