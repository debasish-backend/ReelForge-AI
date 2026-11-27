import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscoveryStudio } from "./DiscoveryStudio";

describe("content discovery studio", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("creates and saves a manual draft without provider credentials", async () => {
    const requests: Array<{ path: string; method: string; body?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        requests.push({
          path: url.pathname,
          method,
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        if (url.pathname.endsWith("/content/providers"))
          return {
            ok: true,
            json: async () => ({
              providers: [
                { id: "manual", available: true },
                { id: "ollama", available: false },
              ],
              stockAvailable: false,
            }),
          };
        if (url.pathname.endsWith("/content/ideas") && method === "GET")
          return { ok: true, json: async () => [] };
        if (url.pathname.endsWith("/content/ideas") && method === "POST")
          return {
            ok: true,
            json: async () => ({
              id: "idea-1",
              provider: "manual",
              ...JSON.parse(String(init?.body)),
            }),
          };
        return {
          ok: false,
          json: async () => ({ message: "Unexpected request" }),
        };
      }),
    );
    render(<DiscoveryStudio onBack={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /new manual draft/i }),
    );
    fireEvent.change(screen.getByLabelText("Topic"), {
      target: { value: "Evening walk" },
    });
    fireEvent.change(screen.getByLabelText("Hook"), {
      target: { value: "The city slows down." },
    });
    fireEvent.change(screen.getByLabelText("On-screen text"), {
      target: { value: "Take the long way home." },
    });
    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "A little space to breathe." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(screen.getByText("Draft saved.")).toBeTruthy());
    const post = requests.find(
      (item) => item.method === "POST" && item.path.endsWith("/content/ideas"),
    );
    expect(JSON.parse(post!.body!)).toMatchObject({
      topic: "Evening walk",
      hook: "The city slows down.",
      scenes: [{ text: "Take the long way home." }],
      caption: "A little space to breathe.",
    });
  });
});
