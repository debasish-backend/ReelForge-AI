import { z } from "zod";

export const projectIdSchema = z.string().uuid();
export const projectCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
  })
  .strict();
export const projectUpdateSchema = projectCreateSchema;
export const paginationSchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
