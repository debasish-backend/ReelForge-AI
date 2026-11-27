import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";

const speechSchema = z
  .object({
    voiceId: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[\w.-]+$/u),
    text: z.string().trim().min(1).max(1200),
    language: z
      .string()
      .min(2)
      .max(16)
      .regex(/^[A-Za-z0-9_-]+$/u),
  })
  .strict();

@Injectable()
export class AudioStudioService {
  private readonly origin: string;
  private readonly token: string;

  constructor(config: ConfigService) {
    const host = config.get<string>("WORKER_HOST", "127.0.0.1");
    const port = Number(config.get<string | number>("WORKER_PORT", 8001));
    if (
      !["127.0.0.1", "localhost"].includes(host) ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535
    )
      throw new Error("Worker loopback configuration is invalid");
    this.origin = `http://${host}:${port}`;
    this.token = config.get<string>("INTERNAL_API_TOKEN", "");
  }

  async voices(language?: string) {
    let response: Response;
    try {
      const query = language ? `?language=${encodeURIComponent(language)}` : "";
      response = await fetch(`${this.origin}/internal/audio/voices${query}`, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new ServiceUnavailableException({
        code: "AUDIO_PROVIDER_UNAVAILABLE",
        message:
          "The local media worker is unavailable. Start ReelForge's worker to check local voices.",
      });
    }
    if (!response.ok)
      throw new BadGatewayException({
        code: "AUDIO_PROVIDER_ERROR",
        message: "The local voice provider could not be checked.",
      });
    return response.json();
  }

  async synthesize(value: unknown): Promise<Uint8Array> {
    const parsed = speechSchema.safeParse(value);
    if (!parsed.success)
      throw new BadRequestException({
        code: "TTS_REQUEST_INVALID",
        message: "Voice, language or narration text is invalid.",
        details: parsed.error.issues,
      });
    let response: Response;
    try {
      response = await fetch(`${this.origin}/internal/audio/speech`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(parsed.data),
        signal: AbortSignal.timeout(130_000),
      });
    } catch {
      throw new ServiceUnavailableException({
        code: "AUDIO_PROVIDER_UNAVAILABLE",
        message: "The local media worker or Piper provider is unavailable.",
      });
    }
    if (!response.ok) {
      const failure = (await response.json().catch(() => ({}))) as {
        detail?: { code?: string; message?: string };
      };
      const detail = failure.detail ?? {};
      const failureBody = {
        code: detail.code ?? "TTS_FAILED",
        message: detail.message ?? "Local narration could not be generated.",
      };
      if (response.status === 503)
        throw new ServiceUnavailableException(failureBody);
      if (response.status === 404) throw new NotFoundException(failureBody);
      throw new BadRequestException(failureBody);
    }
    const audio = new Uint8Array(await response.arrayBuffer());
    if (audio.byteLength === 0 || audio.byteLength > 32 * 1024 * 1024)
      throw new BadGatewayException({
        code: "TTS_OUTPUT_INVALID",
        message: "The local voice provider returned invalid audio.",
      });
    return audio;
  }
}
