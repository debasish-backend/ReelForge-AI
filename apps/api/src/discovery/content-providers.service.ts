import {
  BadGatewayException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  ContentFields,
  generateIdeaSchema,
  parseProviderContent,
} from "./discovery.schemas";

const PROVIDER_TIMEOUT_MS = 30_000;
const MAX_PROVIDER_ATTEMPTS = 2;

export interface ContentProvider {
  readonly id: "manual" | "ollama" | "openai-compatible";
  isConfigured(): boolean;
  generate(topic: string, language: string): Promise<ContentFields>;
}

function stripJsonFence(value: string): string {
  const trimmed = value.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

function outputInstruction(topic: string, language: string, repair = false) {
  return [
    "Create a concise faceless short-form reel plan.",
    `Topic: ${topic}`,
    `Language: ${language}`,
    "Return only one JSON object with exactly these keys: topic, language, hook, scenes, caption, hashtags.",
    "Each scenes item has durationSeconds (number), text (string), visualKeywords (array of strings).",
    "Use 2 to 8 scenes totaling 5 to 60 seconds. Do not include markdown.",
    repair
      ? "The previous output did not match the required JSON shape. Correct it."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

@Injectable()
export class ContentProvidersService {
  private readonly providers: ContentProvider[];

  constructor(private readonly config: ConfigService) {
    this.providers = [
      new ManualContentProvider(),
      new OllamaContentProvider(config),
      new OpenAiCompatibleContentProvider(config),
    ];
  }

  list() {
    return this.providers.map((provider) => ({
      id: provider.id,
      available: provider.isConfigured(),
    }));
  }

  async generate(value: unknown): Promise<{
    provider: string;
    content: ContentFields;
  }> {
    const request = generateIdeaSchema.safeParse(value);
    if (!request.success) {
      throw new BadGatewayException({
        code: "INVALID_CONTENT_REQUEST",
        message:
          "Choose a configured provider and provide a topic and language",
        details: request.error.issues,
      });
    }
    const provider = this.providers.find(
      (item) => item.id === request.data.provider,
    );
    if (!provider?.isConfigured()) {
      throw new ServiceUnavailableException({
        code: "CONTENT_PROVIDER_UNAVAILABLE",
        message: `The ${request.data.provider} provider is not configured`,
      });
    }
    return {
      provider: provider.id,
      content: await provider.generate(
        request.data.topic,
        request.data.language,
      ),
    };
  }
}

class ManualContentProvider implements ContentProvider {
  readonly id = "manual" as const;
  isConfigured() {
    return true;
  }
  async generate(): Promise<ContentFields> {
    throw new ServiceUnavailableException({
      code: "MANUAL_PROVIDER_ONLY",
      message:
        "Manual drafts are created in the editor; no AI credentials are needed.",
    });
  }
}

abstract class ChatContentProvider implements ContentProvider {
  abstract readonly id: "ollama" | "openai-compatible";
  protected abstract endpoint(): string;
  protected abstract headers(): Record<string, string>;
  protected abstract body(prompt: string): unknown;
  protected abstract extract(payload: unknown): string;
  abstract isConfigured(): boolean;

  async generate(topic: string, language: string): Promise<ContentFields> {
    let repair = false;
    for (let attempt = 0; attempt < MAX_PROVIDER_ATTEMPTS; attempt += 1) {
      const payload = await this.request(
        outputInstruction(topic, language, repair),
      );
      let decoded: unknown;
      try {
        decoded = JSON.parse(stripJsonFence(this.extract(payload))) as unknown;
        const parsed = parseProviderContent(decoded);
        if (parsed.topic !== topic || parsed.language !== language) {
          repair = true;
          continue;
        }
        return parsed;
      } catch {
        if (attempt + 1 >= MAX_PROVIDER_ATTEMPTS) break;
        repair = true;
        continue;
      }
    }
    throw new BadGatewayException({
      code: "INVALID_PROVIDER_OUTPUT",
      message:
        "The content provider returned invalid structured content after a bounded retry",
    });
  }

  private async request(prompt: string): Promise<unknown> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
    try {
      const response = await fetch(this.endpoint(), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...this.headers() },
        body: JSON.stringify(this.body(prompt)),
        signal: controller.signal,
        redirect: "error",
      });
      if (response.status === 429) {
        throw new HttpException(
          {
            code: "CONTENT_PROVIDER_RATE_LIMITED",
            message:
              "The content provider rate limit was reached. Try again later.",
          },
          429,
        );
      }
      if (!response.ok) {
        throw new BadGatewayException({
          code: "CONTENT_PROVIDER_FAILED",
          message: `The configured content provider returned HTTP ${response.status}`,
        });
      }
      const text = await boundedText(
        response,
        256 * 1024,
        "CONTENT_PROVIDER_OUTPUT_TOO_LARGE",
        "The content provider response exceeded 256 KiB",
      );
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new BadGatewayException({
          code: "INVALID_PROVIDER_ENVELOPE",
          message: "The provider returned an invalid response envelope",
        });
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (controller.signal.aborted) {
        throw new BadGatewayException({
          code: "CONTENT_PROVIDER_TIMEOUT",
          message: "The content provider did not respond within 30 seconds",
        });
      }
      throw new ServiceUnavailableException({
        code: "CONTENT_PROVIDER_UNREACHABLE",
        message: "The configured content provider could not be reached",
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}

async function boundedText(
  response: Response,
  maximum: number,
  code: string,
  message: string,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        throw new BadGatewayException({ code, message });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(
    Buffer.concat(
      chunks.map((chunk) => Buffer.from(chunk)),
      size,
    ),
  );
}

class OllamaContentProvider extends ChatContentProvider {
  readonly id = "ollama" as const;
  private readonly base: URL;
  private readonly model: string;

  constructor(config: ConfigService) {
    super();
    this.base = safeOllamaUrl(
      config.get<string>("OLLAMA_BASE_URL", "http://127.0.0.1:11434"),
    );
    this.model = config.get<string>("OLLAMA_MODEL", "");
  }
  isConfigured() {
    return Boolean(this.model);
  }
  protected endpoint() {
    return new URL("/api/chat", this.base).toString();
  }
  protected headers() {
    return {};
  }
  protected body(prompt: string) {
    return {
      model: this.model,
      stream: false,
      format: "json",
      messages: [{ role: "user", content: prompt }],
    };
  }
  protected extract(payload: unknown): string {
    const content = (payload as { message?: { content?: unknown } })?.message
      ?.content;
    if (typeof content !== "string")
      throw new Error("Invalid Ollama chat response");
    return content;
  }
}

class OpenAiCompatibleContentProvider extends ChatContentProvider {
  readonly id = "openai-compatible" as const;
  private readonly base: URL | null;
  private readonly key: string;
  private readonly model: string;

  constructor(config: ConfigService) {
    super();
    this.key = config.get<string>("AI_API_KEY", "");
    this.model = config.get<string>("AI_MODEL", "");
    const configured = config.get<string>("AI_BASE_URL", "");
    this.base = configured ? safeCloudUrl(configured) : null;
  }
  isConfigured() {
    return Boolean(this.key && this.model && this.base);
  }
  protected endpoint() {
    const path = this.base!.pathname.replace(/\/$/, "");
    return new URL(`${path}/chat/completions`, this.base!.origin).toString();
  }
  protected headers() {
    return { Authorization: `Bearer ${this.key}` };
  }
  protected body(prompt: string) {
    return {
      model: this.model,
      temperature: 0.7,
      response_format: { type: "json_object" },
      messages: [{ role: "user", content: prompt }],
    };
  }
  protected extract(payload: unknown): string {
    const content = (
      payload as { choices?: Array<{ message?: { content?: unknown } }> }
    )?.choices?.[0]?.message?.content;
    if (typeof content !== "string")
      throw new Error("Invalid chat completions response");
    return content;
  }
}

function safeOllamaUrl(value: string): URL {
  const url = new URL(value);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "::1"].includes(hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "OLLAMA_BASE_URL must be a loopback URL without credentials",
    );
  return url;
}

function safeCloudUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "AI_BASE_URL must be an HTTPS base URL without credentials",
    );
  return url;
}
