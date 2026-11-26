import { z } from "zod";

export const renderJobIdSchema = z.string().uuid();
export const createRenderJobSchema = z
  .object({
    projectVersionId: z.string().uuid(),
    profile: z.enum(["preview", "final"]).default("preview"),
  })
  .strict();
export const renderJobPageSchema = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum([
      "QUEUED",
      "PREPARING",
      "RENDERING",
      "VALIDATING",
      "COMPLETED",
      "FAILED",
      "CANCELLED",
    ])
    .optional(),
});

export type RenderProfile = "preview" | "final";
export type RenderJobState =
  | "QUEUED"
  | "PREPARING"
  | "RENDERING"
  | "VALIDATING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";
