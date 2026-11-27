import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import "./batch.css";
import { API_ORIGIN, API_BASE } from "../api-origin";
const API = API_ORIGIN;

type Scene = {
  text: string;
  durationSeconds?: number;
  visualKeywords: string[];
  assetId?: string;
  startFrame?: number;
  durationFrames?: number;
};
type ReelInput = {
  topic: string;
  language: "English" | "Hindi" | "Odia";
  hook: string;
  caption: string;
  hashtags: string[];
  templateSlug?: string;
  durationSeconds?: number;
  fontAssetId?: string;
  scenes: Scene[];
};
type BatchItem = {
  id: string;
  rowNumber: number;
  reelId: string;
  status: string;
  input: ReelInput;
  plan: {
    templateSlug: string;
    totalFrames: number;
    scenes: Scene[];
    directorNotes: string[];
  } | null;
  errors: Array<{ field: string; message: string }>;
  progress: number;
  renderJobId?: string | null;
  export: null | {
    sizeBytes: number;
    downloadUrl: string;
    reelId: string;
    captionFileName: string;
    captionsDownloadUrl: string;
  };
};
type Batch = {
  id: string;
  name: string;
  profile: "preview" | "final";
  status: string;
  counts: {
    total: number;
    ready: number;
    invalid: number;
    queued: number;
    completed: number;
    failed: number;
    cancelled: number;
  };
  items: BatchItem[];
};
type Preview = {
  rows: Array<{
    rowNumber: number;
    reelId: string;
    input: Partial<ReelInput>;
    status: string;
    errors: Array<{ field: string; message: string }>;
    plan: BatchItem["plan"];
  }>;
  validCount: number;
  invalidCount: number;
  maxRows: number;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, init);
  if (path.endsWith("/captions")) {
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return (await response.blob()) as T;
  }
  const data = (await response.json().catch(() => ({}))) as {
    message?: string;
  };
  if (!response.ok)
    throw new Error(data.message ?? `Request failed (${response.status})`);
  return data as T;
}

function body(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}

function formatBytes(size: number): string {
  return size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} KB`
    : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const sample = `reelId,topic,language,hook,caption,hashtags,template,durationSeconds,scene_1_text,scene_1_visual_keywords,scene_2_text,scene_2_visual_keywords
morning-focus,Morning focus,English,Start your day with one clear goal,Make space for what matters,#focus #morning,ancient-wisdom,10,Write down one priority,notebook | morning light,Close distractions and begin,desk | sunlight`;

export function BatchDirector({ onBack }: { onBack: () => void }) {
  const [batches, setBatches] = useState<
    Array<{
      id: string;
      name: string;
      status: string;
      profile: string;
      rowCount: number;
    }>
  >([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [content, setContent] = useState(sample);
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [name, setName] = useState("My reel batch");
  const [profile, setProfile] = useState<"preview" | "final">("preview");
  const [selected, setSelected] = useState<string[]>([]);
  const [edited, setEdited] = useState<
    Record<
      string,
      { hook: string; caption: string; topic: string; scenes: string }
    >
  >({});
  const [provider, setProvider] = useState("ollama");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const reloadList = async () =>
    setBatches(await request<typeof batches>("/batches"));
  const openBatch = async (id: string) => {
    const value = await request<Batch>(`/batches/${id}`);
    setBatch(value);
    setPreview(null);
    setSelected(
      value.items
        .filter((item) => item.status === "READY")
        .map((item) => item.reelId),
    );
    setEdited(
      Object.fromEntries(
        value.items.map((item) => [
          item.reelId,
          {
            hook: item.input.hook,
            caption: item.input.caption,
            topic: item.input.topic,
            scenes: JSON.stringify(item.input.scenes, null, 2),
          },
        ]),
      ),
    );
  };
  useEffect(() => {
    void reloadList().catch((error: Error) => setMessage(error.message));
  }, []);
  useEffect(() => {
    if (!batch || !["QUEUED", "RUNNING"].includes(batch.status)) return;
    const timer = window.setInterval(
      () =>
        void openBatch(batch.id).catch((error: Error) =>
          setMessage(error.message),
        ),
      2500,
    );
    return () => window.clearInterval(timer);
  }, [batch?.id, batch?.status]);

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      setContent(await file.text());
      setFormat(file.name.toLowerCase().endsWith(".json") ? "json" : "csv");
      setMessage(`${file.name} loaded. Review the preview before saving.`);
    } catch (error) {
      setMessage((error as Error).message);
    }
  };
  const runPreview = async (event: Pick<FormEvent, "preventDefault">) => {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const value = await request<Preview>("/batches/preview", {
        ...body({ name, profile, format, content }),
      });
      setPreview(value);
      setBatch(null);
      setMessage(
        `${value.validCount} valid and ${value.invalidCount} invalid rows. No render jobs have been queued.`,
      );
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const saveDraft = async () => {
    setBusy(true);
    setMessage("");
    try {
      const value = await request<Batch>(
        "/batches",
        body({ name, profile, format, content }),
      );
      await reloadList();
      await openBatch(value.id);
      setMessage(
        "Draft saved. Edit and select rows, then queue them when ready.",
      );
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const saveRow = async (item: BatchItem) => {
    const value = edited[item.reelId];
    if (!value || !batch) return;
    setBusy(true);
    setMessage("");
    try {
      const scenes = JSON.parse(value.scenes) as Scene[];
      const updated = await request<Batch>(
        `/batches/${batch.id}/items/${item.reelId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...item.input, ...value, scenes }),
        },
      );
      setBatch(updated);
      setEdited(
        Object.fromEntries(
          updated.items.map((row) => [
            row.reelId,
            {
              topic: row.input.topic,
              hook: row.input.hook,
              caption: row.input.caption,
              scenes: JSON.stringify(row.input.scenes, null, 2),
            },
          ]),
        ),
      );
      setMessage(`${item.reelId} saved and revalidated.`);
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const suggest = async (item: BatchItem) => {
    if (!batch) return;
    const value = edited[item.reelId];
    setBusy(true);
    setMessage("");
    try {
      const scenes = JSON.parse(value.scenes) as Scene[];
      const result = await request<{ input: ReelInput }>(
        "/batches/suggest-scenes",
        body({ provider, row: { ...item.input, ...value, scenes } }),
      );
      setEdited((current) => ({
        ...current,
        [item.reelId]: {
          ...value,
          scenes: JSON.stringify(result.input.scenes, null, 2),
        },
      }));
      setMessage(
        `AI suggestions received for ${item.reelId}. Save the row to apply them.`,
      );
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const enqueue = async () => {
    if (!batch) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await request<{
        outcomes: Array<{ reelId: string; queued: boolean; error?: string }>;
        batch: Batch;
      }>(`/batches/${batch.id}/enqueue`, body({ reelIds: selected }));
      setBatch(result.batch);
      setMessage(
        result.outcomes
          .map(
            (item) => `${item.reelId}: ${item.queued ? "queued" : item.error}`,
          )
          .join(" · ") || "No rows were queued.",
      );
      await reloadList();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const batchAction = async (action: "cancel" | "retry") => {
    if (!batch) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await request<Batch | { batch: Batch }>(
        `/batches/${batch.id}/${action}`,
        body({}),
      );
      const updated = "batch" in result ? result.batch : result;
      setBatch(updated);
      await reloadList();
      setMessage(
        action === "cancel"
          ? "Batch cancellation requested."
          : "Failed reels were retried.",
      );
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="batch-page">
      <div className="batch-heading">
        <div>
          <div className="eyebrow">BATCH & AI DIRECTOR</div>
          <h1>Build reels in batches</h1>
          <p>
            Import up to 100 reels, review the director’s template and timing,
            then queue only the rows you approve.
          </p>
        </div>
        <button className="secondary" onClick={onBack}>
          Back to library
        </button>
      </div>
      {message && (
        <p className="batch-message" role="status">
          {message}
        </p>
      )}
      <div className="batch-layout">
        <section className="batch-panel batch-import">
          <h2>Import and preview</h2>
          <p>
            CSV columns: topic, language, hook, caption, hashtags, template,
            durationSeconds, and scene_1_text through scene_12_text. JSON
            accepts an array or an <code>items</code> array.
          </p>
          <label>
            Batch name
            <input
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="batch-fields">
            <label>
              Format
              <select
                value={format}
                onChange={(event) =>
                  setFormat(event.target.value as "csv" | "json")
                }
              >
                <option value="csv">CSV</option>
                <option value="json">JSON</option>
              </select>
            </label>
            <label>
              Render profile
              <select
                value={profile}
                onChange={(event) =>
                  setProfile(event.target.value as "preview" | "final")
                }
              >
                <option value="preview">Preview · 360 × 640</option>
                <option value="final">Final · 1080 × 1920</option>
              </select>
            </label>
          </div>
          <label>
            Choose a CSV or JSON file
            <input
              type="file"
              accept=".csv,.json,text/csv,application/json"
              onChange={(event) => void importFile(event.target.files?.[0])}
            />
          </label>
          <label>
            Import content
            <textarea
              rows={9}
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
          </label>
          <div className="batch-actions">
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void runPreview({ preventDefault() {} })}
            >
              Preview rows
            </button>
            {preview && (
              <button
                className="primary"
                disabled={busy}
                onClick={() => void saveDraft()}
              >
                Save draft for review
              </button>
            )}
          </div>
          {preview && (
            <div className="batch-preview-count">
              <b>{preview.validCount} valid</b>
              <b>{preview.invalidCount} need fixes</b>
              <span>Maximum {preview.maxRows} rows</span>
            </div>
          )}
        </section>
        <aside className="batch-panel batch-saved">
          <h2>Saved batches</h2>
          {batches.length ? (
            batches.map((entry) => (
              <button
                key={entry.id}
                className={`batch-saved-item ${batch?.id === entry.id ? "active" : ""}`}
                onClick={() =>
                  void openBatch(entry.id).catch((error: Error) =>
                    setMessage(error.message),
                  )
                }
              >
                <strong>{entry.name}</strong>
                <span>
                  {entry.rowCount} reels · {entry.profile} · {entry.status}
                </span>
              </button>
            ))
          ) : (
            <p className="muted">Saved drafts will appear here.</p>
          )}
        </aside>
      </div>
      {preview && (
        <section className="batch-panel batch-review">
          <h2>Import preview</h2>
          {preview.rows.map((row) => (
            <article className="batch-row" key={row.reelId}>
              <div>
                <b>
                  Row {row.rowNumber} · {row.reelId}
                </b>
                <span>
                  {row.status} · {row.input.topic || "Untitled"}
                </span>
                {row.plan?.directorNotes.map((note) => (
                  <small key={note}>{note}</small>
                ))}
                {row.errors.map((error) => (
                  <p
                    className="batch-error"
                    key={`${error.field}:${error.message}`}
                  >
                    {error.field}: {error.message}
                  </p>
                ))}
              </div>
            </article>
          ))}
        </section>
      )}
      {batch && (
        <section className="batch-panel batch-review">
          <div className="batch-review-heading">
            <div>
              <h2>{batch.name}</h2>
              <p>
                {batch.profile} profile · {batch.counts.completed}/
                {batch.counts.total} complete · {batch.status}
              </p>
            </div>
            <div className="batch-actions">
              <button
                className="secondary"
                disabled={
                  busy ||
                  batch.status === "CANCELLED" ||
                  batch.status === "COMPLETED"
                }
                onClick={() => void batchAction("cancel")}
              >
                Cancel batch
              </button>
              <button
                className="secondary"
                disabled={busy || !batch.counts.failed}
                onClick={() => void batchAction("retry")}
              >
                Retry failed
              </button>
            </div>
          </div>
          {batch.items.map((item) => {
            const value = edited[item.reelId] ?? {
              topic: item.input.topic,
              hook: item.input.hook,
              caption: item.input.caption,
              scenes: JSON.stringify(item.input.scenes, null, 2),
            };
            const locked = Boolean(item.export) || Boolean(item.renderJobId);
            return (
              <article className="batch-row" key={item.reelId}>
                <div className="batch-row-top">
                  <label className="batch-select">
                    <input
                      type="checkbox"
                      checked={selected.includes(item.reelId)}
                      disabled={item.status !== "READY" || locked}
                      onChange={(event) =>
                        setSelected((ids) =>
                          event.target.checked
                            ? [...ids, item.reelId]
                            : ids.filter((id) => id !== item.reelId),
                        )
                      }
                    />
                    Queue
                  </label>
                  <b>
                    Row {item.rowNumber} · {item.reelId}
                  </b>
                  <span
                    className={`job-status status-${item.status.toLowerCase()}`}
                  >
                    {item.status}
                  </span>
                  {item.plan && (
                    <span>
                      {item.plan.templateSlug} ·{" "}
                      {Math.round(item.plan.totalFrames / 30)} sec
                    </span>
                  )}
                </div>
                {!locked && (
                  <div className="batch-editor">
                    <label>
                      Topic
                      <input
                        value={value.topic}
                        onChange={(event) =>
                          setEdited((state) => ({
                            ...state,
                            [item.reelId]: {
                              ...value,
                              topic: event.target.value,
                            },
                          }))
                        }
                      />
                    </label>
                    <label>
                      Hook
                      <input
                        value={value.hook}
                        onChange={(event) =>
                          setEdited((state) => ({
                            ...state,
                            [item.reelId]: {
                              ...value,
                              hook: event.target.value,
                            },
                          }))
                        }
                      />
                    </label>
                    <label>
                      Caption
                      <textarea
                        rows={2}
                        value={value.caption}
                        onChange={(event) =>
                          setEdited((state) => ({
                            ...state,
                            [item.reelId]: {
                              ...value,
                              caption: event.target.value,
                            },
                          }))
                        }
                      />
                    </label>
                    <label>
                      Scenes JSON
                      <textarea
                        rows={Math.min(
                          12,
                          Math.max(4, item.input.scenes.length * 4),
                        )}
                        value={value.scenes}
                        onChange={(event) =>
                          setEdited((state) => ({
                            ...state,
                            [item.reelId]: {
                              ...value,
                              scenes: event.target.value,
                            },
                          }))
                        }
                      />
                    </label>
                    <div className="batch-actions">
                      <button
                        className="secondary"
                        disabled={busy || item.status === "PLANNING"}
                        onClick={() => void saveRow(item)}
                      >
                        Save and validate row
                      </button>
                      <select
                        aria-label={`AI provider for ${item.reelId}`}
                        value={provider}
                        onChange={(event) => setProvider(event.target.value)}
                      >
                        <option value="ollama">Ollama</option>
                        <option value="openai-compatible">
                          OpenAI compatible
                        </option>
                      </select>
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() => void suggest(item)}
                      >
                        Suggest scenes with AI
                      </button>
                    </div>
                  </div>
                )}
                {item.plan?.directorNotes.map((note) => (
                  <small className="batch-note" key={note}>
                    {note}
                  </small>
                ))}
                {item.errors.map((error) => (
                  <p
                    className="batch-error"
                    role="alert"
                    key={`${error.field}:${error.message}`}
                  >
                    {error.field}: {error.message}
                  </p>
                ))}
                {item.renderJobId && (
                  <div className="batch-progress">
                    <progress
                      max={1}
                      value={item.progress}
                      aria-label={`Render progress ${item.reelId}`}
                    />
                    <span>{Math.round(item.progress * 100)}%</span>
                  </div>
                )}
                {item.export && (
                  <div className="batch-actions">
                    <a
                      className="primary button-link"
                      href={`${API}${item.export.downloadUrl}`}
                    >
                      Download MP4 · {formatBytes(item.export.sizeBytes)}
                    </a>
                    <a
                      className="secondary button-link"
                      href={`${API}${item.export.captionsDownloadUrl}`}
                    >
                      Download {item.export.captionFileName}
                    </a>
                  </div>
                )}
              </article>
            );
          })}
          <div className="batch-queue-footer">
            <span>
              {selected.length} selected · {batch.counts.ready} ready ·{" "}
              {batch.counts.invalid} invalid
            </span>
            <button
              className="primary"
              disabled={busy || !selected.length}
              onClick={() => void enqueue()}
            >
              Queue selected reels
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
