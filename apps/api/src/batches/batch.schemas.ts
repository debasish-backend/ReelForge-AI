import { z } from "zod";
import { CATALOG } from "../templates/catalog";

const languageSchema = z.enum(["English", "Hindi", "Odia"]);
const sceneInputSchema = z
  .object({
    durationSeconds: z.number().min(0.5).max(60).optional(),
    text: z.string().trim().min(1).max(500),
    visualKeywords: z
      .array(z.string().trim().min(1).max(80))
      .max(8)
      .default([]),
    assetId: z.string().uuid().optional(),
  })
  .strict();

export const batchRowSchema = z
  .object({
    reelId: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
      .optional(),
    topic: z.string().trim().min(1).max(200),
    language: languageSchema,
    hook: z.string().trim().min(1).max(300),
    caption: z.string().trim().max(2000).default(""),
    hashtags: z
      .array(z.string().regex(/^#[\p{L}\p{N}_]{1,50}$/u))
      .max(20)
      .default([]),
    templateSlug: z
      .enum(CATALOG.map((item) => item.slug) as [string, ...string[]])
      .optional(),
    fontAssetId: z.string().uuid().optional(),
    durationSeconds: z.number().min(5).max(60).optional(),
    scenes: z.array(sceneInputSchema).min(1).max(12),
  })
  .strict();

export const batchImportSchema = z
  .object({
    name: z.string().trim().min(1).max(100).default("Reel batch"),
    profile: z.enum(["preview", "final"]).default("preview"),
    format: z.enum(["csv", "json"]),
    content: z.string().min(1).max(1_000_000),
  })
  .strict();

export const batchIdSchema = z.string().uuid();
export const batchReelIdSchema = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);

export const batchEnqueueSchema = z
  .object({
    reelIds: z.array(batchReelIdSchema).min(1).max(100),
  })
  .strict();

export const directorSuggestionSchema = z
  .object({
    provider: z.enum(["ollama", "openai-compatible"]),
    row: batchRowSchema,
  })
  .strict();

export type BatchRow = z.infer<typeof batchRowSchema>;
