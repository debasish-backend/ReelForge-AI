import { useEffect, useState } from "react";
import { API_BASE } from "../api-origin";
const API = API_BASE;
type Scene = {
  durationSeconds: number;
  text: string;
  visualKeywords: string[];
};
type Idea = {
  id: string;
  provider: string;
  topic: string;
  language: "English" | "Hindi" | "Odia";
  hook: string;
  scenes: Scene[];
  caption: string;
  hashtags: string[];
};
type ProviderState = {
  providers: Array<{ id: string; available: boolean }>;
  stockAvailable: boolean;
};
type StockItem = {
  id: string;
  type: "photo" | "video";
  alt: string;
  thumbnailUrl: string;
  photographer: string;
  photographerUrl: string;
  sourceUrl: string;
  durationSeconds?: number;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, init);
  const value = (await response.json().catch(() => ({}))) as {
    message?: string;
  };
  if (!response.ok)
    throw new Error(value.message ?? `Request failed (${response.status})`);
  return value as T;
}

const draft = (): Omit<Idea, "id" | "provider"> => ({
  topic: "New reel idea",
  language: "English",
  hook: "",
  scenes: [{ durationSeconds: 5, text: "", visualKeywords: [] }],
  caption: "",
  hashtags: [],
});

export function DiscoveryStudio({ onBack }: { onBack: () => void }) {
  const [providerState, setProviderState] = useState<ProviderState | null>(
    null,
  );
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [active, setActive] = useState<Idea | null>(null);
  const [provider, setProvider] = useState("manual");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState<"content" | "stock">("content");
  const [query, setQuery] = useState("");
  const [stockType, setStockType] = useState<"photo" | "video">("photo");
  const [stock, setStock] = useState<StockItem[]>([]);

  const reload = async () => {
    const [state, saved] = await Promise.all([
      request<ProviderState>("/content/providers"),
      request<Idea[]>("/content/ideas"),
    ]);
    setProviderState(state);
    const configured = state.providers.find(
      (item) => item.id !== "manual" && item.available,
    );
    if (configured) setProvider(configured.id);
    setIdeas(saved);
    if (!active && saved[0]) setActive(saved[0]);
  };
  useEffect(() => {
    void reload().catch((error: Error) => setMessage(error.message));
  }, []);

  const beginManual = () => {
    setActive({ ...draft(), id: "", provider: "manual" });
    setMessage("");
  };
  const save = async () => {
    if (!active) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await request<Idea>(
        active.id ? `/content/ideas/${active.id}` : "/content/ideas",
        {
          method: active.id ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            topic: active.topic,
            language: active.language,
            hook: active.hook,
            scenes: active.scenes,
            caption: active.caption,
            hashtags: active.hashtags,
          }),
        },
      );
      setActive(result);
      await reload();
      setActive(result);
      setMessage("Draft saved.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not save draft.",
      );
    } finally {
      setBusy(false);
    }
  };
  const generate = async () => {
    if (!active) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await request<Idea>("/content/ideas/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          topic: active.topic,
          language: active.language,
        }),
      });
      setActive(result);
      await reload();
      setActive(result);
      setMessage("Generated draft saved. Review and edit it before use.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Generation failed.");
    } finally {
      setBusy(false);
    }
  };
  const deleteIdea = async () => {
    if (!active?.id || !window.confirm("Delete this saved content idea?"))
      return;
    setBusy(true);
    try {
      await request(`/content/ideas/${active.id}`, { method: "DELETE" });
      setActive(null);
      await reload();
      setMessage("Draft deleted.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not delete draft.",
      );
    } finally {
      setBusy(false);
    }
  };
  const searchStock = async () => {
    setBusy(true);
    setMessage("");
    try {
      const result = await request<{ items: StockItem[] }>(
        `/stock/search?${new URLSearchParams({ query, type: stockType, orientation: "portrait" })}`,
      );
      setStock(result.items);
      if (!result.items.length) setMessage("No stock results found.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Stock search failed.",
      );
    } finally {
      setBusy(false);
    }
  };
  const importStock = async (item: StockItem) => {
    setBusy(true);
    setMessage("");
    try {
      const result = await request<{
        asset: { displayName: string };
        attribution: string;
      }>(`/stock/${encodeURIComponent(item.id)}/import`, { method: "POST" });
      setMessage(
        `Imported ${result.asset.displayName}. ${result.attribution}. Open a project to add it to the timeline.`,
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not import stock media.",
      );
    } finally {
      setBusy(false);
    }
  };
  const updateScene = (index: number, update: Partial<Scene>) => {
    if (!active) return;
    setActive({
      ...active,
      scenes: active.scenes.map((scene, itemIndex) =>
        itemIndex === index ? { ...scene, ...update } : scene,
      ),
    });
  };

  return (
    <section className="discovery-page">
      <header className="discovery-heading">
        <div>
          <button className="quiet-button" onClick={onBack}>
            ← Library
          </button>
          <p className="eyebrow">OPTIONAL CONTENT TOOLS</p>
          <h1>Ideas & stock</h1>
          <p>
            Draft a reel plan offline, use an optional configured AI provider,
            or search Pexels stock.
          </p>
        </div>
        <div className="discovery-tabs">
          <button
            className={tab === "content" ? "selected" : ""}
            onClick={() => setTab("content")}
          >
            Content studio
          </button>
          <button
            className={tab === "stock" ? "selected" : ""}
            onClick={() => setTab("stock")}
          >
            Stock search
          </button>
        </div>
      </header>
      {message && (
        <p className="discovery-message" role="status">
          {message}
        </p>
      )}
      {tab === "content" ? (
        <div className="idea-layout">
          <aside className="idea-list">
            <button className="primary-button" onClick={beginManual}>
              + New manual draft
            </button>
            <h2>Saved ideas</h2>
            {ideas.map((idea) => (
              <button
                key={idea.id}
                className={`idea-list-item ${active?.id === idea.id ? "active" : ""}`}
                onClick={() => setActive(idea)}
              >
                <b>{idea.topic}</b>
                <span>
                  {idea.language} · {idea.provider}
                </span>
              </button>
            ))}
            {!ideas.length && (
              <p className="muted-copy">Your saved ideas appear here.</p>
            )}
          </aside>
          <div className="idea-editor">
            {active ? (
              <>
                <div className="idea-editor-top">
                  <div>
                    <span className="eyebrow">
                      {active.provider.toUpperCase()} DRAFT
                    </span>
                    <h2>Edit content</h2>
                  </div>
                  <div className="idea-actions">
                    <button
                      className="quiet-button"
                      disabled={!active.id || busy}
                      onClick={() => void deleteIdea()}
                    >
                      Delete
                    </button>
                    <button
                      className="primary-button"
                      disabled={busy}
                      onClick={() => void save()}
                    >
                      {busy ? "Working…" : "Save draft"}
                    </button>
                  </div>
                </div>
                <label>
                  Topic
                  <input
                    value={active.topic}
                    maxLength={200}
                    onChange={(event) =>
                      setActive({ ...active, topic: event.target.value })
                    }
                  />
                </label>
                <label>
                  Language
                  <select
                    value={active.language}
                    onChange={(event) =>
                      setActive({
                        ...active,
                        language: event.target.value as Idea["language"],
                      })
                    }
                  >
                    <option>English</option>
                    <option>Hindi</option>
                    <option>Odia</option>
                  </select>
                </label>
                <label>
                  Hook
                  <textarea
                    rows={2}
                    value={active.hook}
                    onChange={(event) =>
                      setActive({ ...active, hook: event.target.value })
                    }
                  />
                </label>
                <div className="scene-heading">
                  <h3>Scenes</h3>
                  <button
                    className="quiet-button"
                    onClick={() =>
                      setActive({
                        ...active,
                        scenes: [
                          ...active.scenes,
                          { durationSeconds: 5, text: "", visualKeywords: [] },
                        ],
                      })
                    }
                  >
                    Add scene
                  </button>
                </div>
                {active.scenes.map((scene, index) => (
                  <fieldset className="scene-card" key={index}>
                    <legend>Scene {index + 1}</legend>
                    <label>
                      Duration (seconds)
                      <input
                        type="number"
                        min="0.5"
                        max="60"
                        step="0.5"
                        value={scene.durationSeconds}
                        onChange={(event) =>
                          updateScene(index, {
                            durationSeconds: Number(event.target.value),
                          })
                        }
                      />
                    </label>
                    <label>
                      On-screen text
                      <textarea
                        rows={2}
                        value={scene.text}
                        onChange={(event) =>
                          updateScene(index, { text: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      Visual keywords
                      <input
                        value={scene.visualKeywords.join(", ")}
                        onChange={(event) =>
                          updateScene(index, {
                            visualKeywords: event.target.value
                              .split(",")
                              .map((word) => word.trim())
                              .filter(Boolean),
                          })
                        }
                      />
                    </label>
                    {active.scenes.length > 1 && (
                      <button
                        className="quiet-button"
                        onClick={() =>
                          setActive({
                            ...active,
                            scenes: active.scenes.filter(
                              (_, itemIndex) => itemIndex !== index,
                            ),
                          })
                        }
                      >
                        Remove scene
                      </button>
                    )}
                  </fieldset>
                ))}
                <label>
                  Caption
                  <textarea
                    rows={3}
                    value={active.caption}
                    onChange={(event) =>
                      setActive({ ...active, caption: event.target.value })
                    }
                  />
                </label>
                <label>
                  Hashtags
                  <input
                    value={active.hashtags.join(" ")}
                    onChange={(event) =>
                      setActive({
                        ...active,
                        hashtags: event.target.value
                          .split(/\s+/)
                          .filter(Boolean),
                      })
                    }
                    placeholder="#story #reels"
                  />
                </label>
                <div className="generate-row">
                  <label>
                    AI provider
                    <select
                      value={provider}
                      onChange={(event) => setProvider(event.target.value)}
                    >
                      {(providerState?.providers ?? [])
                        .filter((item) => item.id !== "manual")
                        .map((item) => (
                          <option
                            key={item.id}
                            value={item.id}
                            disabled={!item.available}
                          >
                            {item.id}
                            {item.available
                              ? " (configured)"
                              : " (not configured)"}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    className="primary-button"
                    disabled={
                      busy ||
                      !providerState?.providers.some(
                        (item) => item.id === provider && item.available,
                      )
                    }
                    onClick={() => void generate()}
                  >
                    {busy ? "Generating…" : "Generate structured draft"}
                  </button>
                </div>
                <p className="muted-copy">
                  Provider credentials stay in the API process environment.
                  Generated text is saved as an editable draft; verify accuracy
                  and rights before production.
                </p>
              </>
            ) : (
              <div className="empty-discovery">
                <h2>Choose or create an idea</h2>
                <p>Manual content works without AI or stock credentials.</p>
                <button className="primary-button" onClick={beginManual}>
                  Create manual draft
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <section className="stock-panel">
          <div className="stock-search">
            <label>
              Search Pexels
              <input
                value={query}
                maxLength={120}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void searchStock();
                }}
                placeholder="e.g. rain on city street"
              />
            </label>
            <label>
              Media
              <select
                value={stockType}
                onChange={(event) =>
                  setStockType(event.target.value as "photo" | "video")
                }
              >
                <option value="photo">Photos</option>
                <option value="video">Videos</option>
              </select>
            </label>
            <button
              className="primary-button"
              disabled={
                busy ||
                !providerState?.stockAvailable ||
                query.trim().length < 2
              }
              onClick={() => void searchStock()}
            >
              Search
            </button>
          </div>
          {!providerState?.stockAvailable && (
            <p className="muted-copy">
              Add PEXELS_API_KEY to the local .env file to enable stock search.
              Manual content stays available offline.
            </p>
          )}
          <p className="stock-credit">
            Search results are provided by{" "}
            <a href="https://www.pexels.com/" target="_blank" rel="noreferrer">
              Pexels
            </a>
            . Creator credit is shown with every result and recorded in imported
            asset metadata.
          </p>
          <div className="stock-grid">
            {stock.map((item) => (
              <article className="stock-card" key={item.id}>
                <img
                  src={item.thumbnailUrl}
                  alt={item.alt || `Pexels ${item.type}`}
                  loading="lazy"
                />
                <div>
                  <p>
                    {item.type === "photo"
                      ? "Photo"
                      : `Video${item.durationSeconds ? ` · ${item.durationSeconds}s` : ""}`}{" "}
                    by{" "}
                    <a
                      href={item.photographerUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {item.photographer}
                    </a>{" "}
                    on Pexels
                  </p>
                  <a href={item.sourceUrl} target="_blank" rel="noreferrer">
                    View source
                  </a>
                  <button
                    className="primary-button"
                    disabled={busy}
                    onClick={() => void importStock(item)}
                  >
                    Import to library
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}
