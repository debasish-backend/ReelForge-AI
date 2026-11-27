import { isAbsolute, resolve } from "node:path";
import { config as loadDotEnv } from "dotenv";
import { z } from "zod";

const schema = z.object({
  WEB_HOST: z.literal("127.0.0.1").default("127.0.0.1"),
  WEB_PORT: z.coerce.number().int().min(1024).max(65535).default(5173),
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().min(1024).max(65535).default(3000),
  STORAGE_ROOT: z.string().default("./storage"),
  INTERNAL_API_TOKEN: z.string().min(32),
});
export function validateRuntimeConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env === process.env) {
    loadDotEnv({ path: resolve(__dirname, "../../../.env"), override: false });
  }
  const parsed = schema.parse(env);
  if (!isAbsolute(parsed.STORAGE_ROOT))
    throw new Error("STORAGE_ROOT must be an absolute path.");
  if (parsed.API_HOST !== "127.0.0.1" && parsed.API_HOST !== "localhost")
    throw new Error("API_HOST must bind to loopback.");
  return {
    webOrigin: `http://${parsed.WEB_HOST}:${parsed.WEB_PORT}`,
    apiHost: parsed.API_HOST,
    apiPort: parsed.API_PORT,
    storageRoot: resolve(parsed.STORAGE_ROOT),
  };
}
