import { z } from "zod";

export const platformSchema = z.enum(["instagram", "tiktok", "youtube-shorts"]);
export const calendarStatusSchema = z.enum(["DRAFT", "READY", "PUBLISHED"]);
const cleanText = (maximum: number) =>
  z
    .string()
    .trim()
    .max(maximum)
    .refine((value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value));
const dateTime = z.string().datetime({ offset: true });
const id = z.string().uuid();
const hashtag = z.string().regex(/^#[\p{L}\p{N}_]{1,50}$/u);

export const calendarCreateSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(
        (value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value),
      ),
    platform: platformSchema,
    scheduledAt: dateTime,
    caption: cleanText(5000),
    hashtags: z.array(hashtag).max(30),
    renderJobId: id.nullable().optional(),
    coverAssetId: id.nullable().optional(),
  })
  .strict();

export const calendarUpdateSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(
        (value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value),
      )
      .optional(),
    platform: platformSchema.optional(),
    status: calendarStatusSchema.optional(),
    scheduledAt: dateTime.optional(),
    caption: cleanText(5000).optional(),
    hashtags: z.array(hashtag).max(30).optional(),
    renderJobId: id.nullable().optional(),
    coverAssetId: id.nullable().optional(),
    publishedUrl: z.string().url().nullable().optional(),
    publishedAt: dateTime.nullable().optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "Provide at least one field to update",
  );

const optionalCount = z
  .number()
  .int()
  .min(0)
  .max(2_147_483_647)
  .nullable()
  .optional();
export const analyticsInputSchema = z
  .object({
    reach: optionalCount,
    watchTimeSeconds: z
      .number()
      .min(0)
      .max(1_000_000_000)
      .nullable()
      .optional(),
    saves: optionalCount,
    shares: optionalCount,
    followersGained: optionalCount,
  })
  .strict()
  .refine(
    (value) =>
      Object.values(value).some((item) => item !== undefined && item !== null),
    "Enter at least one metric; blank metrics remain unknown",
  );

export const dateRangeSchema = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    timezoneOffsetMinutes: z
      .string()
      .regex(/^-?\d+$/)
      .optional(),
  })
  .strict();

export const calendarIdSchema = id;
export const analyticsInput = analyticsInputSchema;
export type Platform = z.infer<typeof platformSchema>;
export type CalendarStatus = z.infer<typeof calendarStatusSchema>;
export type CalendarCreate = z.infer<typeof calendarCreateSchema>;
