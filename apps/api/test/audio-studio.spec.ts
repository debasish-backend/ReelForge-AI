import { BadRequestException } from "@nestjs/common";
import { AudioStudioService } from "../src/audio-studio/audio-studio.service";

describe("local audio studio proxy", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function service() {
    const config = {
      get: (key: string, fallback?: unknown) =>
        ({
          WORKER_HOST: "127.0.0.1",
          WORKER_PORT: 8001,
          INTERNAL_API_TOKEN: "x".repeat(48),
        })[key] ?? fallback,
    };
    return new AudioStudioService(config as never);
  }

  it("discovers voices through authenticated loopback worker requests", async () => {
    const response = {
      ok: true,
      json: async () => ({ available: false, voices: [] }),
    };
    global.fetch = jest.fn().mockResolvedValue(response) as typeof fetch;
    await expect(service().voices("hi_IN")).resolves.toEqual({
      available: false,
      voices: [],
    });
    expect(global.fetch).toHaveBeenCalledWith(
      "http://127.0.0.1:8001/internal/audio/voices?language=hi_IN",
      expect.objectContaining({
        headers: { Authorization: `Bearer ${"x".repeat(48)}` },
      }),
    );
  });

  it("bounds narration input, forwards it privately, and returns generated WAV bytes", async () => {
    const bytes = Uint8Array.from([82, 73, 70, 70]);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => bytes.buffer,
    }) as typeof fetch;
    await expect(
      service().synthesize({
        voiceId: "voice-en",
        language: "en_US",
        text: "Hello locally.",
      }),
    ).resolves.toEqual(bytes);
    const request = (global.fetch as jest.Mock).mock
      .calls[0]![1] as RequestInit;
    expect(request.headers).toMatchObject({
      Authorization: `Bearer ${"x".repeat(48)}`,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(request.body))).toEqual({
      voiceId: "voice-en",
      language: "en_US",
      text: "Hello locally.",
    });
    await expect(
      service().synthesize({
        voiceId: "../outside",
        language: "en_US",
        text: "x",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("returns the provider's clear unavailable voice error", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      json: async () => ({
        detail: { code: "TTS_UNAVAILABLE", message: "Piper is not installed." },
      }),
    }) as typeof fetch;
    await expect(
      service().synthesize({
        voiceId: "missing",
        language: "hi_IN",
        text: "नमस्ते",
      }),
    ).rejects.toMatchObject({
      response: {
        code: "TTS_UNAVAILABLE",
        message: "Piper is not installed.",
      },
    });
  });
});
