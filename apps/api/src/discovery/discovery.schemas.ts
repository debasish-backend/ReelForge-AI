import { z } from "zod";

const plainText = (maximum: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .refine((value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value));

export const sceneSchema = z
  .object({
    durationSeconds: z.number().min(0.5).max(60),
    text: plainText(500),
    visualKeywords: z.array(plainText(80)).max(8),
  })
  .strict();

const contentFieldsObject = z
  .object({
    topic: plainText(200),
    language: z.enum(["English", "Hindi", "Odia"]),
    hook: plainText(300),
    scenes: z.array(sceneSchema).min(1).max(12),
    caption: plainText(2000),
    hashtags: z.array(z.string().regex(/^#[\p{L}\p{N}_]{1,50}$/u)).max(20),
  })
  .strict();

export const contentFieldsSchema = contentFieldsObject.superRefine(
  (value, context) => {
    const duration = value.scenes.reduce(
      (total, scene) => total + scene.durationSeconds,
      0,
    );
    if (duration < 5 || duration > 60) {
      context.addIssue({
        code: "custom",
        path: ["scenes"],
        message: "Scene durations must total between 5 and 60 seconds",
      });
    }
  },
);

export const createIdeaSchema = contentFieldsSchema;
export const updateIdeaSchema = contentFieldsSchema;
export const generateIdeaSchema = z
  .object({
    provider: z.enum(["ollama", "openai-compatible"]),
    topic: plainText(200),
    language: z.enum(["English", "Hindi", "Odia"]),
  })
  .strict();
export const ideaIdSchema = z.string().uuid();

export type ContentFields = z.infer<typeof contentFieldsSchema>;
export type Scene = z.infer<typeof sceneSchema>;

export function parseProviderContent(value: unknown): ContentFields {
  return contentFieldsSchema.parse(value);
}
