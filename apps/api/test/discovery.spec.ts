import { BadGatewayException, HttpException } from "@nestjs/common";
import { ContentProvidersService } from "../src/discovery/content-providers.service";
import { DiscoveryService } from "../src/discovery/discovery.service";

const validPlan = {
  topic: "night rain",
  language: "English",
  hook: "The city sounds different after midnight.",
  scenes: [
    {
      durationSeconds: 5,
      text: "Listen to the rain",
      visualKeywords: ["rain", "street lights"],
    },
  ],
  caption: "A quiet moment in the city.",
  hashtags: ["#city", "#rain"],
};

function config(values: Record<string, string> = {}) {
  return {
    get: (key: string, fallback = "") => values[key] ?? fallback,
  } as never;
}

function openAiResponse(content: string, status = 200) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("optional content generation providers", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("retries malformed structured model output once and validates the corrected JSON", async () => {
    const calls: RequestInit[] = [];
    global.fetch = jest.fn(async (_url: string | URL, init?: RequestInit) => {
      calls.push(init ?? {});
      return openAiResponse(
        calls.length === 1 ? "not json" : JSON.stringify(validPlan),
      );
    }) as typeof fetch;
    const providers = new ContentProvidersService(
      config({
        AI_BASE_URL: "https://api.example.test/v1",
        AI_API_KEY: "secret",
        AI_MODEL: "test-model",
      }),
    );
    const result = await providers.generate({
      provider: "openai-compatible",
      topic: "night rain",
      language: "English",
    });
    expect(result.content).toEqual(validPlan);
    expect(calls).toHaveLength(2);
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.example.test/v1/chat/completions",
      expect.anything(),
    );
    expect(JSON.parse(String(calls[1]!.body)).messages[0].content).toContain(
      "Correct it",
    );
    expect((calls[0]!.headers as Record<string, string>).Authorization).toBe(
      "Bearer secret",
    );
  });

  it("preserves provider rate-limit responses without retrying", async () => {
    global.fetch = jest.fn(
      async () => new Response("limited", { status: 429 }),
    ) as typeof fetch;
    const providers = new ContentProvidersService(
      config({
        AI_BASE_URL: "https://api.example.test/v1",
        AI_API_KEY: "secret",
        AI_MODEL: "test-model",
      }),
    );
    await expect(
      providers.generate({
        provider: "openai-compatible",
        topic: "night rain",
        language: "English",
      }),
    ).rejects.toMatchObject({ status: 429 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps manual mode available while rejecting non-loopback Ollama URLs", async () => {
    const providers = new ContentProvidersService(config());
    expect(providers.list()).toEqual([
      { id: "manual", available: true },
      { id: "ollama", available: false },
      { id: "openai-compatible", available: false },
    ]);
    expect(
      () =>
        new ContentProvidersService(
          config({
            OLLAMA_BASE_URL: "http://192.168.1.2:11434",
            OLLAMA_MODEL: "model",
          }),
        ),
    ).toThrow("loopback URL");
  });
});

describe("Pexels stock discovery", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function service(
    assetImporter = jest.fn(async () => ({
      asset: { id: "asset-id", displayName: "photo.jpg" },
    })),
  ) {
    const database = { contentIdea: {} };
    const assets = { importStream: assetImporter };
    const providers = { list: () => [{ id: "manual", available: true }] };
    return {
      instance: new DiscoveryService(
        database as never,
        assets as never,
        providers as never,
        config({ PEXELS_API_KEY: "pexels-secret" }),
      ),
      assetImporter,
    };
  }

  const pexelsPhoto = {
    id: 1234,
    url: "https://www.pexels.com/photo/night-city-1234/",
    photographer: "Sample Photographer",
    photographer_url: "https://www.pexels.com/@sample/",
    alt: "City in rain",
    src: {
      large2x: "https://images.pexels.com/photos/1234/large.jpeg",
      medium: "https://images.pexels.com/photos/1234/medium.jpeg",
    },
  };

  it("caches successful search results and records Pexels license and creator attribution on import", async () => {
    const importer = jest.fn(
      async (
        request: AsyncIterable<Buffer> & { headers: Record<string, string> },
        options: Record<string, string>,
      ) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        expect(Buffer.concat(chunks).toString()).toBe("real image bytes");
        expect(request.headers["content-length"]).toBe(
          String("real image bytes".length),
        );
        return { asset: { id: "asset-id", displayName: options.name } };
      },
    );
    const { instance } = service(importer);
    const calls: Array<string | URL | Request> = [];
    global.fetch = jest.fn(async (input: string | URL | Request) => {
      calls.push(input);
      if (String(input).startsWith("https://api.pexels.com"))
        return Response.json({ photos: [pexelsPhoto] });
      return new Response("real image bytes", {
        headers: { "content-type": "image/jpeg" },
      });
    }) as typeof fetch;
    const query = {
      query: "night city",
      type: "photo",
      orientation: "portrait",
    };
    const first = await instance.searchStock(query);
    const second = await instance.searchStock(query);
    expect(first).toMatchObject({
      cached: false,
      items: [{ id: "photo:1234", photographer: "Sample Photographer" }],
    });
    expect(second).toMatchObject({ cached: true });
    expect(calls).toHaveLength(1);

    const imported = await instance.importStock("photo:1234");
    expect(imported).toMatchObject({
      license: "Pexels License",
      attribution: "Photo by Sample Photographer on Pexels",
    });
    expect(importer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: "image",
        license: "Pexels License",
        source: expect.stringContaining("Sample Photographer"),
      }),
    );
  });

  it("retains Pexels attribution when imported bytes deduplicate against an existing library asset", async () => {
    const update = jest.fn(async (_id: string, fields: unknown) => fields);
    const database = { contentIdea: {} };
    const assets = {
      importStream: async () => ({
        asset: {
          id: "existing-asset",
          displayName: "already-imported.jpg",
          source: "Local source",
          license: "User license",
        },
        deduplicated: true,
      }),
      update,
    };
    const instance = new DiscoveryService(
      database as never,
      assets as never,
      { list: () => [] } as never,
      config({ PEXELS_API_KEY: "key" }),
    );
    global.fetch = jest.fn(async (input: string | URL | Request) =>
      String(input).startsWith("https://api.pexels.com")
        ? Response.json({ photos: [pexelsPhoto] })
        : new Response("duplicate bytes", {
            headers: { "content-type": "image/jpeg" },
          }),
    ) as typeof fetch;
    await instance.searchStock({
      query: "night city",
      type: "photo",
      orientation: "portrait",
    });
    await instance.importStock("photo:1234");
    expect(update).toHaveBeenCalledWith("existing-asset", {
      license: "User license; Pexels License",
      source: expect.stringContaining(
        "Local source | Photo by Sample Photographer on Pexels",
      ),
    });
  });

  it("rejects unapproved redirects and reports upstream rate limits", async () => {
    const { instance } = service();
    global.fetch = jest.fn(async (input: string | URL | Request) => {
      if (String(input).startsWith("https://api.pexels.com"))
        return Response.json({ photos: [pexelsPhoto] });
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/private" },
      });
    }) as typeof fetch;
    await instance.searchStock({
      query: "night city",
      type: "photo",
      orientation: "portrait",
    });
    await expect(instance.importStock("photo:1234")).rejects.toBeInstanceOf(
      BadGatewayException,
    );

    const limited = service().instance;
    global.fetch = jest.fn(
      async () =>
        new Response("", { status: 429, headers: { "retry-after": "42" } }),
    ) as typeof fetch;
    await expect(
      limited.searchStock({
        query: "rain scene",
        type: "photo",
        orientation: "portrait",
      }),
    ).rejects.toMatchObject({
      status: 429,
      response: expect.objectContaining({ retryAfterSeconds: 42 }),
    });
  });

  it("rejects IDs outside the Pexels result token format", async () => {
    const { instance } = service();
    await expect(
      instance.importStock("https://127.0.0.1/file"),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
