import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import "./planner.css";
import { API_ORIGIN, API_BASE } from "../api-origin";
const API = API_BASE;
type Platform = "instagram" | "tiktok" | "youtube-shorts";
type Metrics = {
  reach: number | null;
  watchTimeSeconds: number | null;
  saves: number | null;
  shares: number | null;
  followersGained: number | null;
};
type MetricSummary = {
  value: number | null;
  knownEntries: number;
  totalEntries: number;
  complete: boolean;
};
type Entry = {
  id: string;
  title: string;
  platform: Platform;
  status: "DRAFT" | "READY" | "PUBLISHED";
  scheduledAt: string;
  caption: string;
  hashtags: string[];
  renderJobId: string | null;
  coverAssetId: string | null;
  render: null | {
    id: string;
    projectName: string;
    status: string;
    export: null | { sizeBytes: number; checksum: string; downloadUrl: string };
  };
  cover: null | { id: string; name: string; thumbnailUrl: string };
  publishedUrl: string | null;
  publishedAt: string | null;
  analytics: (Metrics & { recordedAt: string }) | null;
};
type RenderOption = {
  id: string;
  projectName: string;
  profile: string;
  completedAt: string | null;
  export: { sizeBytes: number; downloadUrl: string };
};
type CoverOption = {
  id: string;
  displayName: string;
  thumbnailUrl: string;
  mimeType: string;
};
type Dashboard = {
  publishedEntries: number;
  metrics: Record<keyof Metrics, MetricSummary>;
  followerConversionRatePercent: {
    value: number | null;
    eligibleEntries: number;
    totalEntries: number;
  };
};
type EditorForm = {
  title: string;
  platform: Platform;
  scheduledAt: string;
  caption: string;
  hashtags: string;
  status: Entry["status"];
  renderJobId: string;
  coverAssetId: string;
  publishedUrl: string;
  reach: string;
  watchTimeSeconds: string;
  saves: string;
  shares: string;
  followersGained: string;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, init);
  const result = (await response.json().catch(() => ({}))) as {
    message?: string;
  };
  if (!response.ok)
    throw new Error(result.message ?? `Request failed (${response.status})`);
  return result as T;
}

function jsonRequest(method: "POST" | "PATCH", value: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}

function localDateKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localDateKeyFromInstant(value: string): string {
  return localDateKey(new Date(value));
}

function plusDays(dateKey: string, amount: number): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function mondayOf(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  const day = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - day);
  return date.toISOString().slice(0, 10);
}

function toLocalDateTime(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function toIso(value: string): string | null {
  return value ? new Date(value).toISOString() : null;
}

function emptyForm(date: string): EditorForm {
  return {
    title: "",
    platform: "instagram",
    scheduledAt: `${date}T12:00`,
    caption: "",
    hashtags: "",
    status: "DRAFT",
    renderJobId: "",
    coverAssetId: "",
    publishedUrl: "",
    reach: "",
    watchTimeSeconds: "",
    saves: "",
    shares: "",
    followersGained: "",
  };
}

function formFromEntry(entry: Entry): EditorForm {
  return {
    title: entry.title,
    platform: entry.platform,
    scheduledAt: toLocalDateTime(entry.scheduledAt),
    caption: entry.caption,
    hashtags: entry.hashtags.join(" "),
    status: entry.status,
    renderJobId: entry.renderJobId ?? "",
    coverAssetId: entry.coverAssetId ?? "",
    publishedUrl: entry.publishedUrl ?? "",
    reach: entry.analytics?.reach?.toString() ?? "",
    watchTimeSeconds: entry.analytics?.watchTimeSeconds?.toString() ?? "",
    saves: entry.analytics?.saves?.toString() ?? "",
    shares: entry.analytics?.shares?.toString() ?? "",
    followersGained: entry.analytics?.followersGained?.toString() ?? "",
  };
}

function metricNumber(value: string, decimal = false): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) &&
    parsed >= 0 &&
    (decimal || Number.isInteger(parsed))
    ? parsed
    : null;
}

function showMetric(metric: MetricSummary, suffix = ""): string {
  if (metric.value === null) return "Unknown";
  const value = Number.isInteger(metric.value)
    ? metric.value.toLocaleString()
    : metric.value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  return `${value}${suffix}`;
}

export function PlannerStudio({ onBack }: { onBack: () => void }) {
  const [weekStart, setWeekStart] = useState(() => mondayOf(localDateKey()));
  const weekEnd = plusDays(weekStart, 6);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [renders, setRenders] = useState<RenderOption[]>([]);
  const [covers, setCovers] = useState<CoverOption[]>([]);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [selectedDate, setSelectedDate] = useState(localDateKey());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<EditorForm>(() => emptyForm(localDateKey()));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const selectedEntry =
    entries.find((entry) => entry.id === selectedId) ?? null;
  const weekDates = useMemo(
    () => Array.from({ length: 7 }, (_, index) => plusDays(weekStart, index)),
    [weekStart],
  );
  const timezoneOffsetMinutes = new Date().getTimezoneOffset();
  const query = new URLSearchParams({
    from: weekStart,
    to: weekEnd,
    timezoneOffsetMinutes: String(timezoneOffsetMinutes),
  }).toString();
  const csvUrl = `${API}/planner/exports.csv?${query}`;

  const reload = async () => {
    const [calendar, exportList, imagePage, analytics] = await Promise.all([
      request<{ items: Entry[] }>(`/planner/calendar?${query}`),
      request<RenderOption[]>("/planner/exports"),
      request<{ items: CoverOption[] }>(
        "/assets?page=1&pageSize=100&kind=image",
      ),
      request<Dashboard>(`/planner/analytics?${query}`),
    ]);
    setEntries(calendar.items);
    setRenders(exportList);
    setCovers(imagePage.items);
    setDashboard(analytics);
    if (selectedId && !calendar.items.some((entry) => entry.id === selectedId))
      setSelectedId(null);
  };

  useEffect(() => {
    void reload().catch((error: Error) => setMessage(error.message));
  }, [weekStart]);

  const startNew = (date: string) => {
    setSelectedDate(date);
    setSelectedId(null);
    setForm(emptyForm(date));
    setMessage("");
  };

  const openEntry = (entry: Entry) => {
    setSelectedDate(localDateKeyFromInstant(entry.scheduledAt));
    setSelectedId(entry.id);
    setForm(formFromEntry(entry));
    setMessage("");
  };

  const submitEntry = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const details = {
      title: form.title,
      platform: form.platform,
      scheduledAt: toIso(form.scheduledAt),
      caption: form.caption,
      hashtags: form.hashtags
        .split(/[\s,]+/)
        .map((tag) => tag.trim())
        .filter(Boolean),
      renderJobId: form.renderJobId || null,
      coverAssetId: form.coverAssetId || null,
    };
    try {
      const saved = selectedId
        ? await request<Entry>(
            `/planner/calendar/${selectedId}`,
            jsonRequest("PATCH", {
              ...details,
              status: form.status,
              publishedUrl: form.publishedUrl.trim() || null,
            }),
          )
        : await request<Entry>(
            "/planner/calendar",
            jsonRequest("POST", details),
          );
      setSelectedId(saved.id);
      setForm(formFromEntry(saved));
      await reload();
      setMessage("Calendar entry saved.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveMetrics = async () => {
    if (!selectedId) return;
    const raw = [
      form.reach,
      form.watchTimeSeconds,
      form.saves,
      form.shares,
      form.followersGained,
    ];
    const metrics = {
      reach: metricNumber(form.reach),
      watchTimeSeconds: metricNumber(form.watchTimeSeconds, true),
      saves: metricNumber(form.saves),
      shares: metricNumber(form.shares),
      followersGained: metricNumber(form.followersGained),
    };
    if (
      raw.some(
        (value, index) =>
          value.trim() && Object.values(metrics)[index] === null,
      )
    ) {
      setMessage(
        "Metrics must be non-negative numbers; reach, saves, shares and followers must be whole numbers.",
      );
      return;
    }
    if (Object.values(metrics).every((value) => value === null)) {
      setMessage("Enter at least one metric. Leave unknown values blank.");
      return;
    }
    setBusy(true);
    try {
      await request(
        `/planner/calendar/${selectedId}/analytics`,
        jsonRequest("POST", metrics),
      );
      await reload();
      setMessage("Published metrics saved.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeDraft = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      await request(`/planner/calendar/${selectedId}`, { method: "DELETE" });
      setSelectedId(null);
      setForm(emptyForm(selectedDate));
      await reload();
      setMessage("Calendar entry deleted.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const setField = <Key extends keyof EditorForm>(
    key: Key,
    value: EditorForm[Key],
  ) => setForm((current) => ({ ...current, [key]: value }));
  const metricSummary = dashboard?.metrics;

  return (
    <section className="planner-page">
      <header className="planner-heading">
        <div>
          <div className="eyebrow">PUBLISHING PREPARATION</div>
          <h1>Content planner</h1>
          <p>
            Plan posts, prepare platform-specific captions, and record results
            after you publish manually.
          </p>
        </div>
        <div className="planner-heading-actions">
          <button className="secondary" onClick={onBack}>
            Back to library
          </button>
          <a className="secondary planner-link" href={csvUrl}>
            Export CSV
          </a>
        </div>
      </header>
      <p className="planner-manual-note">
        Manual publishing only. ReelForge does not post to social platforms.
      </p>
      {message && (
        <p className="planner-message" role="status">
          {message}
        </p>
      )}

      <section
        className="planner-analytics"
        aria-label="Published post analytics"
      >
        <MetricCard title="Reach" metric={metricSummary?.reach} />
        <MetricCard
          title="Watch time"
          metric={metricSummary?.watchTimeSeconds}
          suffix=" sec"
        />
        <MetricCard title="Saves" metric={metricSummary?.saves} />
        <MetricCard title="Shares" metric={metricSummary?.shares} />
        <article className="planner-metric">
          <span>Follower conversion</span>
          <strong>
            {dashboard?.followerConversionRatePercent.value === null ||
            !dashboard
              ? "Unknown"
              : `${dashboard.followerConversionRatePercent.value}%`}
          </strong>
          <small>
            {dashboard
              ? `${dashboard.followerConversionRatePercent.eligibleEntries}/${dashboard.publishedEntries} posts have reach and follower data`
              : "Loading reported metrics"}
          </small>
        </article>
      </section>

      <div className="planner-week-toolbar">
        <div>
          <h2>Weekly calendar</h2>
          <span>
            {new Date(`${weekStart}T12:00:00`).toLocaleDateString(undefined, {
              month: "long",
              day: "numeric",
            })}{" "}
            –{" "}
            {new Date(`${weekEnd}T12:00:00`).toLocaleDateString(undefined, {
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
          </span>
        </div>
        <div className="planner-heading-actions">
          <button
            className="secondary"
            aria-label="Previous week"
            onClick={() => {
              const next = plusDays(weekStart, -7);
              setWeekStart(next);
              startNew(next);
            }}
          >
            ← Week
          </button>
          <button
            className="secondary"
            onClick={() => {
              const current = mondayOf(localDateKey());
              setWeekStart(current);
              startNew(localDateKey());
            }}
          >
            This week
          </button>
          <button
            className="secondary"
            aria-label="Next week"
            onClick={() => {
              const next = plusDays(weekStart, 7);
              setWeekStart(next);
              startNew(next);
            }}
          >
            Week →
          </button>
        </div>
      </div>

      <div className="planner-layout">
        <section className="planner-week" aria-label="Posts by day">
          {weekDates.map((date) => {
            const dayEntries = entries.filter(
              (entry) => localDateKeyFromInstant(entry.scheduledAt) === date,
            );
            return (
              <article
                className={`planner-day ${date === selectedDate ? "selected" : ""}`}
                key={date}
              >
                <button
                  className="planner-day-heading"
                  onClick={() => startNew(date)}
                >
                  <span>
                    {new Date(`${date}T12:00:00`).toLocaleDateString(
                      undefined,
                      { weekday: "short" },
                    )}
                  </span>
                  <strong>{new Date(`${date}T12:00:00`).getDate()}</strong>
                  <small>+ Add post</small>
                </button>
                {dayEntries.map((entry) => (
                  <button
                    className={`planner-entry planner-status-${entry.status.toLowerCase()} ${selectedId === entry.id ? "active" : ""}`}
                    key={entry.id}
                    onClick={() => openEntry(entry)}
                  >
                    <strong>{entry.title}</strong>
                    <span>
                      {entry.platform.replace("-", " ")} · {entry.status}
                    </span>
                    <small>
                      {new Date(entry.scheduledAt).toLocaleTimeString([], {
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </small>
                  </button>
                ))}
                {!dayEntries.length && (
                  <p className="planner-empty-day">No posts planned</p>
                )}
              </article>
            );
          })}
        </section>

        <aside className="planner-editor">
          <div className="planner-editor-heading">
            <div>
              <div className="eyebrow">
                {selectedId ? "POST DETAILS" : "NEW POST"}
              </div>
              <h2>
                {selectedId
                  ? (selectedEntry?.title ?? "Calendar post")
                  : "Prepare a post"}
              </h2>
            </div>
            {selectedId && selectedEntry?.status !== "PUBLISHED" && (
              <button
                className="quiet-button"
                disabled={busy}
                onClick={() => void removeDraft()}
              >
                Delete
              </button>
            )}
          </div>
          <form onSubmit={(event) => void submitEntry(event)}>
            <label>
              Post title
              <input
                required
                maxLength={120}
                value={form.title}
                onChange={(event) => setField("title", event.target.value)}
              />
            </label>
            <div className="planner-form-grid">
              <label>
                Platform
                <select
                  value={form.platform}
                  onChange={(event) =>
                    setField("platform", event.target.value as Platform)
                  }
                >
                  <option value="instagram">Instagram</option>
                  <option value="tiktok">TikTok</option>
                  <option value="youtube-shorts">YouTube Shorts</option>
                </select>
              </label>
              <label>
                Status
                <select
                  value={form.status}
                  onChange={(event) =>
                    setField(
                      "status",
                      event.target.value as EditorForm["status"],
                    )
                  }
                >
                  <option value="DRAFT">Draft</option>
                  <option value="READY">Ready</option>
                  <option value="PUBLISHED">Published manually</option>
                </select>
              </label>
            </div>
            <label>
              Schedule
              <input
                required
                type="datetime-local"
                value={form.scheduledAt}
                onChange={(event) =>
                  setField("scheduledAt", event.target.value)
                }
              />
            </label>
            <label>
              Platform caption
              <textarea
                rows={5}
                maxLength={5000}
                value={form.caption}
                onChange={(event) => setField("caption", event.target.value)}
              />
            </label>
            <label>
              Hashtags
              <input
                value={form.hashtags}
                placeholder="#reels #story"
                onChange={(event) => setField("hashtags", event.target.value)}
              />
              <small>Separate hashtags with spaces or commas.</small>
            </label>
            <label>
              Completed reel export
              <select
                value={form.renderJobId}
                onChange={(event) =>
                  setField("renderJobId", event.target.value)
                }
              >
                <option value="">No export linked</option>
                {renders.map((render) => (
                  <option value={render.id} key={render.id}>
                    {render.projectName} · {render.profile} ·{" "}
                    {render.id.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Cover image
              <select
                value={form.coverAssetId}
                onChange={(event) =>
                  setField("coverAssetId", event.target.value)
                }
              >
                <option value="">No cover selected</option>
                {covers.map((cover) => (
                  <option value={cover.id} key={cover.id}>
                    {cover.displayName}
                  </option>
                ))}
              </select>
            </label>
            {form.status === "PUBLISHED" && (
              <label>
                Published URL (required)
                <input
                  type="url"
                  value={form.publishedUrl}
                  onChange={(event) =>
                    setField("publishedUrl", event.target.value)
                  }
                  placeholder="https://…"
                />
              </label>
            )}
            <button className="primary planner-save" disabled={busy}>
              {busy ? "Saving…" : selectedId ? "Save post" : "Save draft"}
            </button>
          </form>
          {selectedEntry && selectedEntry.render?.export && (
            <a
              className="planner-download"
              href={`${API_ORIGIN}${selectedEntry.render.export.downloadUrl}`}
            >
              Download linked MP4 (
              {Math.round(selectedEntry.render.export.sizeBytes / 1024)} KB)
            </a>
          )}
          {selectedEntry && selectedEntry.cover && (
            <img
              className="planner-cover-preview"
              src={`${API_ORIGIN}${selectedEntry.cover.thumbnailUrl}`}
              alt={`Cover for ${selectedEntry.title}`}
            />
          )}
          {selectedId &&
            (form.status === "READY" || form.status === "PUBLISHED") && (
              <a
                className="primary planner-bundle"
                href={`${API}/planner/calendar/${selectedId}/bundle`}
              >
                Download publishing bundle (.zip)
              </a>
            )}

          {selectedId && form.status === "PUBLISHED" && (
            <section className="planner-metrics-form">
              <h3>Record actual results</h3>
              <p>
                Blank fields remain unknown. Enter only values from the
                platform.
              </p>
              <div className="planner-form-grid">
                <MetricInput
                  label="Reach"
                  value={form.reach}
                  onChange={(value) => setField("reach", value)}
                />
                <MetricInput
                  label="Watch time (seconds)"
                  value={form.watchTimeSeconds}
                  onChange={(value) => setField("watchTimeSeconds", value)}
                  decimal
                />
                <MetricInput
                  label="Saves"
                  value={form.saves}
                  onChange={(value) => setField("saves", value)}
                />
                <MetricInput
                  label="Shares"
                  value={form.shares}
                  onChange={(value) => setField("shares", value)}
                />
                <MetricInput
                  label="Followers gained"
                  value={form.followersGained}
                  onChange={(value) => setField("followersGained", value)}
                />
              </div>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void saveMetrics()}
              >
                Save metrics
              </button>
              {selectedEntry?.analytics && (
                <small>
                  Last updated{" "}
                  {new Date(
                    selectedEntry.analytics.recordedAt,
                  ).toLocaleString()}
                </small>
              )}
            </section>
          )}
        </aside>
      </div>
    </section>
  );
}

function MetricCard({
  title,
  metric,
  suffix = "",
}: {
  title: string;
  metric?: MetricSummary;
  suffix?: string;
}) {
  return (
    <article className="planner-metric">
      <span>{title}</span>
      <strong>{metric ? showMetric(metric, suffix) : "Unknown"}</strong>
      <small>
        {metric
          ? metric.knownEntries === metric.totalEntries &&
            metric.totalEntries > 0
            ? `Reported for ${metric.knownEntries} posts`
            : `Reported for ${metric.knownEntries}/${metric.totalEntries} posts`
          : "Loading reported metrics"}
      </small>
    </article>
  );
}

function MetricInput({
  label,
  value,
  onChange,
  decimal = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  decimal?: boolean;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min="0"
        step={decimal ? "0.1" : "1"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
