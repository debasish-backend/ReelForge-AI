import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TemplateGallery } from "./TemplateGallery";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("previews template variables and creates a duplicate project", async () => {
  const calls: Array<{ path: string; body?: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      calls.push({
        path,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      const value = path.endsWith("/templates")
        ? [
            {
              slug: "midnight-rain",
              name: "Midnight Rain",
              version: 1,
              design: {
                tagline: "After dark",
                background: "#111c30",
                accent: "#a8c8e8",
                title: "The rain remembers",
                subtitle: "A quiet line",
                animation: "word-reveal",
                visualEffect: "vignette",
              },
            },
          ]
        : path.endsWith("/brand-profiles")
          ? []
          : path.endsWith("/assets")
            ? { items: [] }
            : { id: "created-project" };
      return { ok: true, json: async () => value };
    }),
  );
  const open = vi.fn();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TemplateGallery onOpenProject={open} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /Midnight Rain/ }));
  fireEvent.change(screen.getByLabelText("Headline"), {
    target: { value: "A new story" },
  });
  expect(
    screen.getByLabelText("Midnight Rain template preview").textContent,
  ).toContain("A new story");
  fireEvent.click(
    screen.getByRole("button", { name: "Create project from template" }),
  );
  await waitFor(() => expect(open).toHaveBeenCalledWith("created-project"));
  const submitted = calls.find((call) => call.path.endsWith("/instantiate"));
  expect(JSON.parse(submitted?.body ?? "{}")).toMatchObject({
    title: "A new story",
    templateVersion: 1,
  });
});
