import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import "./diagnostics.css";
import { API_BASE } from "../api-origin";
const API = API_BASE;

type Diagnostics = {
  appVersion: string;
  nodeVersion: string;
  platform: string;
  storage: { totalBytes: number; freeBytes: number };
  database: { connected: boolean; fileBytes: number };
  queue: Record<string, number>;
  assetCount: number;
  proxyCache: { fileCount: number; bytes: number };
  worker: {
    available: boolean;
    textShapingReady?: boolean;
    renderConcurrency?: number;
    encoderThreads?: number;
    ffmpeg?: {
      version: string | null;
      selected: string | null;
      fallbackReason: string | null;
      encoders: Record<string, { listed: boolean; smokeTest: boolean }>;
      ffprobeAvailable: boolean;
    };
    storage?: { freeBytes: number; totalBytes: number };
    reason?: string;
  };
};

function bytes(value: number): string {
  if (value < 1024 * 1024) return `${Math.max(0, Math.round(value / 1024))} KB`;
  if (value < 1024 * 1024 * 1024)
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

async function responseJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, init);
  const body = (await response.json().catch(() => ({}))) as {
    code?: string;
    message?: string;
  };
  if (!response.ok)
    throw new Error(body.message ?? `Request failed (${response.status})`);
  return body as T;
}

export function DiagnosticsStudio({ onBack }: { onBack: () => void }) {
  const queryClient = useQueryClient();
  const [selectedArchive, setSelectedArchive] = useState<File | null>(null);
  const [restorePhrase, setRestorePhrase] = useState("");
  const [notice, setNotice] = useState("");
  const diagnostics = useQuery({
    queryKey: ["diagnostics"],
    queryFn: () => responseJson<Diagnostics>("/diagnostics"),
    refetchInterval: 30_000,
  });
  const cleanup = useMutation({
    mutationFn: () =>
      responseJson<{ removedEntries: number; removedProxyFiles: number }>(
        "/diagnostics/cleanup",
        { method: "POST" },
      ),
    onSuccess: async (result) => {
      setNotice(
        `Cleanup removed ${result.removedEntries} stale render files and ${result.removedProxyFiles} unused proxies.`,
      );
      await queryClient.invalidateQueries({ queryKey: ["diagnostics"] });
    },
    onError: (error: Error) => setNotice(error.message),
  });
  const restore = useMutation({
    mutationFn: async () => {
      if (!selectedArchive)
        throw new Error("Choose a ReelForge backup archive.");
      if (restorePhrase !== "RESTORE")
        throw new Error(
          "Type RESTORE to confirm replacing the current local library.",
        );
      return responseJson<{ restored: true }>("/diagnostics/restore", {
        method: "POST",
        headers: { "Content-Type": "application/gzip" },
        body: selectedArchive,
      });
    },
    onSuccess: async () => {
      setNotice(
        "Backup restored. The local library now contains the saved snapshot.",
      );
      setSelectedArchive(null);
      setRestorePhrase("");
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => setNotice(error.message),
  });

  const value = diagnostics.data;
  const encoder = value?.worker.ffmpeg;
  const nvenc = encoder?.encoders.h264_nvenc;
  const qsv = encoder?.encoders.h264_qsv;
  const cpu = encoder?.encoders.libx264;

  return (
    <section className="diagnostics-page" aria-labelledby="diagnostics-title">
      <div className="diagnostics-heading">
        <div>
          <button className="quiet-button" onClick={onBack}>
            ← Library
          </button>
          <p className="eyebrow">LOCAL HEALTH & RECOVERY</p>
          <h1 id="diagnostics-title">Diagnostics</h1>
          <p>
            Check local rendering, storage and backups. ReelForge automatically
            selects a tested H.264 encoder; composition filters and text layers
            run on the CPU. No secrets are shown here.
          </p>
        </div>
        <button
          className="secondary"
          onClick={() => void diagnostics.refetch()}
          disabled={diagnostics.isFetching}
        >
          {diagnostics.isFetching ? "Checking…" : "Refresh checks"}
        </button>
      </div>

      {diagnostics.isError && (
        <p className="diagnostics-error" role="alert">
          {diagnostics.error.message}
        </p>
      )}
      {notice && (
        <p className="diagnostics-notice" role="status">
          {notice}
        </p>
      )}

      {value && (
        <>
          <div className="diagnostics-grid">
            <article className="diagnostic-card">
              <span className="diagnostic-kicker">STORAGE</span>
              <strong>{bytes(value.storage.freeBytes)} free</strong>
              <p>{bytes(value.storage.totalBytes)} total on this volume</p>
              <p>{bytes(value.database.fileBytes)} SQLite database</p>
            </article>
            <article className="diagnostic-card">
              <span className="diagnostic-kicker">RENDERER</span>
              <strong>
                {value.worker.available
                  ? "Worker connected"
                  : "Worker unavailable"}
              </strong>
              <p>
                {encoder?.version ?? value.worker.reason ?? "No FFmpeg report"}
              </p>
              <p>
                Selected: <b>{encoder?.selected ?? "none"}</b>
                {encoder?.fallbackReason ? ` · ${encoder.fallbackReason}` : ""}
              </p>
            </article>
            <article className="diagnostic-card">
              <span className="diagnostic-kicker">ENCODER CHECKS</span>
              <p>
                NVIDIA NVENC:{" "}
                {nvenc?.listed
                  ? nvenc.smokeTest
                    ? "ready"
                    : "listed, smoke test failed"
                  : "not available"}
              </p>
              <p>
                Quick Sync:{" "}
                {qsv?.listed
                  ? qsv.smokeTest
                    ? "ready"
                    : "listed, smoke test failed"
                  : "not available"}
              </p>
              <p>
                CPU libx264:{" "}
                {cpu?.listed
                  ? cpu.smokeTest
                    ? "ready"
                    : "smoke test failed"
                  : "not available"}
              </p>
              <p>
                ffprobe: {encoder?.ffprobeAvailable ? "ready" : "unavailable"}
              </p>
            </article>
            <article className="diagnostic-card">
              <span className="diagnostic-kicker">LOCAL LIBRARY</span>
              <strong>{value.assetCount} assets</strong>
              <p>
                {value.proxyCache.fileCount} cached previews ·{" "}
                {bytes(value.proxyCache.bytes)}
              </p>
              <p>
                {Object.entries(value.queue)
                  .map(([state, count]) => `${count} ${state.toLowerCase()}`)
                  .join(" · ") || "No render jobs"}
              </p>
            </article>
          </div>

          <div className="diagnostics-sections">
            <section
              className="diagnostic-panel"
              aria-labelledby="backup-title"
            >
              <p className="eyebrow">PORTABLE RECOVERY</p>
              <h2 id="backup-title">Back up your local work</h2>
              <p>
                The archive contains your SQLite library, imported assets, fonts
                and local voice models. Proxy previews are cache files and can
                be rebuilt.
              </p>
              <a
                className="primary diagnostic-download"
                href={`${API}/diagnostics/backup`}
              >
                Download full backup
              </a>
              <div className="diagnostic-divider" />
              <h3>Restore a backup</h3>
              <p>
                Restore replaces the current library and media folders. Keep
                another backup before proceeding.
              </p>
              <label className="diagnostic-file-label">
                Backup archive (.tar.gz)
                <input
                  type="file"
                  accept=".gz,.tgz,application/gzip,application/x-gzip"
                  onChange={(event) =>
                    setSelectedArchive(event.currentTarget.files?.[0] ?? null)
                  }
                />
              </label>
              <label className="diagnostic-confirm-label">
                Type RESTORE to confirm replacing local data
                <input
                  value={restorePhrase}
                  onChange={(event) =>
                    setRestorePhrase(event.currentTarget.value)
                  }
                  autoComplete="off"
                />
              </label>
              <button
                className="danger-action"
                disabled={
                  !selectedArchive ||
                  restorePhrase !== "RESTORE" ||
                  restore.isPending
                }
                onClick={() => restore.mutate()}
              >
                {restore.isPending ? "Restoring…" : "Restore backup"}
              </button>
            </section>
            <section
              className="diagnostic-panel"
              aria-labelledby="maintenance-title"
            >
              <p className="eyebrow">SAFE MAINTENANCE</p>
              <h2 id="maintenance-title">Clean unused cache files</h2>
              <p>
                Removes old interrupted render work directories, partial files
                and proxy files that no longer match an imported asset. Active
                jobs and recent uploads are retained.
              </p>
              <button
                className="secondary"
                disabled={cleanup.isPending}
                onClick={() => cleanup.mutate()}
              >
                {cleanup.isPending ? "Cleaning…" : "Run safe cleanup"}
              </button>
              <div className="diagnostic-meta">
                App {value.appVersion} · Node {value.nodeVersion} ·{" "}
                {value.platform}
              </div>
            </section>
          </div>
        </>
      )}
    </section>
  );
}
