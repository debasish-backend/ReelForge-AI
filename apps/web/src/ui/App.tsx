import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { io } from "socket.io-client";
import type { HealthResponse } from "@reelforge/shared-types";

const API_ORIGIN = "http://127.0.0.1:3000";
const API_BASE = `${API_ORIGIN}/api/v1`;

type Page<T> = { items: T[]; total: number; page: number; pageSize: number };
type ManifestTrack = {
  id: string;
  type: string;
  assetId?: string;
  fontAssetId?: string;
  [key: string]: unknown;
};
type Manifest = {
  schemaVersion: 1;
  projectId: string;
  composition: {
    width: number;
    height: number;
    fps: number;
    durationFrames: number;
  };
  tracks: ManifestTrack[];
  export: {
    format: "mp4";
    videoCodec: "libx264";
    pixelFormat: "yuv420p";
    faststart: true;
  };
};
type ProjectVersion = {
  id: string;
  projectId: string;
  version: number;
  manifest: Manifest;
  createdAt: string;
};
type Project = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  latestVersion: ProjectVersion | null;
};
type Asset = {
  id: string;
  originalName: string;
  displayName: string;
  kind: "video" | "image" | "audio" | "font";
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  metadata: {
    durationSeconds?: number | null;
    streams?: Array<{ width?: number; height?: number; codec?: string }>;
  };
  license: string | null;
  source: string | null;
  thumbnailUrl: string | null;
  contentUrl: string;
  createdAt: string;
};
type ApiFailure = Error & { code?: string; status?: number };
type RenderAttempt = {
  id: string;
  number: number;
  status: string;
  progress: number;
  startedAt: string;
  finishedAt: string | null;
  error: { code: string; message: string | null } | null;
};
type RenderJob = {
  id: string;
  projectVersionId: string | null;
  projectName: string;
  versionNumber: number;
  profile: "preview" | "final";
  status: string;
  progress: number;
  sequence: number;
  attemptCount: number;
  cancelRequested: boolean;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  error: { code: string; message: string | null } | null;
  attempts: RenderAttempt[];
  export: {
    id: string;
    checksum: string;
    sizeBytes: number;
    createdAt: string;
    downloadUrl: string;
    metadata: {
      width: number;
      height: number;
      fps: number;
      durationSeconds: number;
    };
  } | null;
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, init);
  const value = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    const error = new Error(
      typeof value.message === "string"
        ? value.message
        : `Request failed (${response.status})`,
    ) as ApiFailure;
    error.code = typeof value.code === "string" ? value.code : undefined;
    error.status = response.status;
    throw error;
  }
  return value as T;
}

function jsonBody(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}

function readProjectId(pathname: string): string | null {
  const matched = /^\/projects\/([0-9a-f-]{36})\/?$/i.exec(pathname);
  return matched?.[1] ?? null;
}

function formatBytes(size: number): string {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds?: number | null): string | null {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds))
    return null;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function useRoute() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const navigate = useCallback((path: string) => {
    window.history.pushState({}, "", path);
    setPathname(path);
  }, []);
  return {
    projectId: readProjectId(pathname),
    isRenderQueue: pathname === "/renders",
    navigate,
  };
}

export function App() {
  const queryClient = useQueryClient();
  const { projectId, isRenderQueue, navigate } = useRoute();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api<HealthResponse>("/health"),
    refetchInterval: 15000,
  });

  return (
    <main className="shell">
      <header className="topbar">
        <button
          className="brand-home"
          onClick={() => navigate("/")}
          aria-label="ReelForge AI home"
        >
          <span className="brand-mark" aria-hidden="true">
            R
          </span>
          <span className="brand-name">
            ReelForge <b>AI</b>
          </span>
        </button>
        <span className="local-badge">
          <i /> LOCAL STUDIO
        </span>
        <span className="topbar-spacer" />
        {(projectId || isRenderQueue) && (
          <button className="quiet-button" onClick={() => navigate("/")}>
            Library
          </button>
        )}
        <button
          className="quiet-button queue-nav"
          onClick={() => navigate("/renders")}
          aria-current={isRenderQueue ? "page" : undefined}
        >
          Render queue
        </button>
        <span className="avatar" aria-hidden="true">
          S
        </span>
      </header>

      {isRenderQueue ? (
        <RenderQueueScreen />
      ) : projectId ? (
        <ProjectScreen
          projectId={projectId}
          onBack={() => navigate("/")}
          onOpenQueue={() => navigate("/renders")}
        />
      ) : (
        <LibraryScreen onOpenProject={(id) => navigate(`/projects/${id}`)} />
      )}

      <footer>
        <span>
          REELFORGE AI <i>·</i> PRIVATE BY DESIGN
        </span>
        <span className="health" role="status" aria-live="polite">
          <i className={health.isSuccess ? "online" : "offline"} />
          {health.isSuccess
            ? "API connected"
            : health.isError
              ? "API unavailable"
              : "Connecting to local API…"}
        </span>
      </footer>
      <span className="sr-only" aria-live="polite">
        {queryClient.isFetching() ? "Updating local library" : ""}
      </span>
    </main>
  );
}

function LibraryScreen({
  onOpenProject,
}: {
  onOpenProject: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [assetPage, setAssetPage] = useState(1);
  const [assetKind, setAssetKind] = useState("");
  const [notice, setNotice] = useState("");
  const [uploadKind, setUploadKind] = useState<Asset["kind"]>("video");
  const [license, setLicense] = useState("");
  const [source, setSource] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "n" && event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setCreating(true);
      }
      if (event.key === "Escape") setCreating(false);
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  const projects = useQuery({
    queryKey: ["projects", 1],
    queryFn: () => api<Page<Project>>("/projects?page=1&pageSize=24"),
  });
  const assets = useQuery({
    queryKey: ["assets", assetPage, assetKind],
    queryFn: () =>
      api<Page<Asset>>(
        `/assets?page=${assetPage}&pageSize=12${assetKind ? `&kind=${assetKind}` : ""}`,
      ),
  });
  const createProject = useMutation({
    mutationFn: (name: string) => api<Project>("/projects", jsonBody({ name })),
    onSuccess: async (project) => {
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      window.history.pushState({}, "", `/projects/${project.id}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
      setCreating(false);
      setProjectName("");
    },
  });
  const uploadAsset = useMutation({
    mutationFn: async () => {
      if (!selectedFile) throw new Error("Choose a file to import");
      const query = new URLSearchParams({
        kind: uploadKind,
        name: selectedFile.name,
      });
      if (license.trim()) query.set("license", license.trim());
      if (source.trim()) query.set("source", source.trim());
      return api<{ asset: Asset; deduplicated: boolean }>(
        `/assets/import?${query}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: selectedFile,
        },
      );
    },
    onSuccess: async ({ asset, deduplicated }) => {
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      setNotice(
        deduplicated
          ? `${asset.displayName} is already in your library.`
          : `${asset.displayName} added to your library.`,
      );
      setSelectedFile(null);
      setLicense("");
      setSource("");
      const input = document.querySelector<HTMLInputElement>("#asset-file");
      if (input) input.value = "";
    },
  });
  const deleteAsset = useMutation({
    mutationFn: (assetId: string) =>
      api(`/assets/${assetId}`, { method: "DELETE" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      setNotice("Asset removed from your library.");
    },
  });

  const onCreate = (event: FormEvent) => {
    event.preventDefault();
    if (projectName.trim()) createProject.mutate(projectName.trim());
  };
  const onUpload = (event: FormEvent) => {
    event.preventDefault();
    uploadAsset.mutate();
  };

  return (
    <>
      <section className="welcome library-welcome">
        <div className="eyebrow">YOUR CREATIVE WORKSPACE</div>
        <h1>
          Make something
          <br />
          <em>worth watching.</em>
        </h1>
        <p>Shape an idea into a short-form story, one frame at a time.</p>
        <div className="actions">
          <button
            className="primary"
            onClick={() => setCreating((open) => !open)}
          >
            ＋ Create a project <kbd>Ctrl N</kbd>
          </button>
          <a className="secondary button-link" href="#asset-library">
            Browse your media <span>↘</span>
          </a>
        </div>
      </section>

      {creating && (
        <form className="create-panel" onSubmit={onCreate}>
          <label htmlFor="project-name">Project name</label>
          <input
            id="project-name"
            autoFocus
            maxLength={100}
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            placeholder="A story to tell"
          />
          <button
            className="primary"
            type="submit"
            disabled={!projectName.trim() || createProject.isPending}
          >
            {createProject.isPending ? "Creating…" : "Create project"}
          </button>
          <button
            className="quiet-button"
            type="button"
            onClick={() => setCreating(false)}
          >
            Cancel
          </button>
          {createProject.error && (
            <p className="form-error" role="alert">
              {createProject.error.message}
            </p>
          )}
        </form>
      )}

      <section className="library-section">
        <div className="section-heading">
          <h2>Recent projects</h2>
          <span>
            YOUR LIBRARY <b>{projects.data?.total ?? 0}</b>
          </span>
        </div>
        {projects.isLoading ? (
          <p className="muted">Loading projects…</p>
        ) : projects.error ? (
          <InlineError error={projects.error} />
        ) : projects.data?.items.length ? (
          <div className="project-grid">
            {projects.data.items.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                onOpen={() => onOpenProject(project.id)}
              />
            ))}
          </div>
        ) : (
          <div className="empty-card">
            <div className="film-icon" aria-hidden="true">
              <span>▶</span>
            </div>
            <h3>Your next story starts here.</h3>
            <p>Projects you create will live here, saved on this device.</p>
          </div>
        )}
      </section>

      <section className="library-section" id="asset-library">
        <div className="section-heading media-heading">
          <div>
            <h2>Media library</h2>
            <p>Local video, images, audio and licensed fonts</p>
          </div>
          <span>
            ASSETS <b>{assets.data?.total ?? 0}</b>
          </span>
        </div>
        <form className="upload-panel" onSubmit={onUpload}>
          <div className="upload-fields">
            <label className="file-field" htmlFor="asset-file">
              <span>Choose a file</span>
              <input
                className="sr-only"
                id="asset-file"
                type="file"
                accept="video/*,image/*,audio/*,.ttf,.otf"
                onChange={(event) =>
                  setSelectedFile(event.target.files?.[0] ?? null)
                }
              />
              <small>
                {selectedFile
                  ? `${selectedFile.name} · ${formatBytes(selectedFile.size)}`
                  : "No file selected"}
              </small>
            </label>
            <label>
              Asset type
              <select
                value={uploadKind}
                onChange={(event) =>
                  setUploadKind(event.target.value as Asset["kind"])
                }
              >
                <option value="video">Video</option>
                <option value="image">Image</option>
                <option value="audio">Audio</option>
                <option value="font">Font</option>
              </select>
            </label>
            <label>
              License
              <input
                value={license}
                onChange={(event) => setLicense(event.target.value)}
                maxLength={500}
                placeholder="e.g. CC0, OFL-1.1"
              />
            </label>
            <label>
              Source / attribution
              <input
                value={source}
                onChange={(event) => setSource(event.target.value)}
                maxLength={2000}
                placeholder="Optional source or creator"
              />
            </label>
          </div>
          <button
            className="primary"
            type="submit"
            disabled={!selectedFile || uploadAsset.isPending}
          >
            {uploadAsset.isPending
              ? "Importing and probing…"
              : "Import to library"}
          </button>
          {uploadAsset.error && (
            <p className="form-error" role="alert">
              {uploadAsset.error.message}
            </p>
          )}
        </form>
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        {deleteAsset.error && (
          <p className="form-error" role="alert">
            {deleteAsset.error.message}
          </p>
        )}
        <div className="asset-toolbar">
          <label htmlFor="asset-filter">Filter assets</label>
          <select
            id="asset-filter"
            value={assetKind}
            onChange={(event) => {
              setAssetKind(event.target.value);
              setAssetPage(1);
            }}
          >
            <option value="">All types</option>
            <option value="video">Video</option>
            <option value="image">Images</option>
            <option value="audio">Audio</option>
            <option value="font">Fonts</option>
          </select>
        </div>
        {assets.isLoading ? (
          <p className="muted">Loading media…</p>
        ) : assets.error ? (
          <InlineError error={assets.error} />
        ) : assets.data?.items.length ? (
          <>
            <div className="asset-grid">
              {assets.data.items.map((asset) => (
                <AssetCard
                  key={asset.id}
                  asset={asset}
                  onDelete={() => deleteAsset.mutate(asset.id)}
                />
              ))}
            </div>
            <Pagination
              page={assetPage}
              pageSize={12}
              total={assets.data.total}
              onPage={setAssetPage}
            />
          </>
        ) : (
          <div className="empty-library">
            <strong>Your media stays on this device.</strong>
            <span>
              Import a video, image, sound or licensed font to get started.
            </span>
          </div>
        )}
      </section>
    </>
  );
}

function ProjectCard({
  project,
  onOpen,
}: {
  project: Project;
  onOpen: () => void;
}) {
  return (
    <button className="project-card" onClick={onOpen}>
      <span className="project-card-art" aria-hidden="true">
        <span>▶</span>
        <small>9:16</small>
      </span>
      <span className="project-card-copy">
        <strong>{project.name}</strong>
        <small>
          Version {project.latestVersion?.version ?? 1} · Edited{" "}
          {new Date(project.updatedAt).toLocaleDateString()}
        </small>
      </span>
      <span className="card-arrow" aria-hidden="true">
        ↗
      </span>
    </button>
  );
}

function AssetCard({
  asset,
  onDelete,
  onAdd,
}: {
  asset: Asset;
  onDelete?: () => void;
  onAdd?: () => void;
}) {
  const contentUrl = `${API_ORIGIN}${asset.contentUrl}`;
  const thumbnailUrl = asset.thumbnailUrl
    ? `${API_ORIGIN}${asset.thumbnailUrl}`
    : null;
  const duration = formatDuration(asset.metadata.durationSeconds);
  return (
    <article className="asset-card">
      <div className="asset-preview">
        {asset.kind === "video" ? (
          <video
            controls
            preload="none"
            poster={thumbnailUrl ?? undefined}
            src={contentUrl}
            aria-label={`Preview ${asset.displayName}`}
          />
        ) : asset.kind === "audio" ? (
          <>
            <img src={thumbnailUrl ?? undefined} alt="" />
            <audio
              controls
              preload="none"
              src={contentUrl}
              aria-label={`Play ${asset.displayName}`}
            />
          </>
        ) : asset.kind === "image" && thumbnailUrl ? (
          <img src={thumbnailUrl} alt={`Preview ${asset.displayName}`} />
        ) : (
          <div className="font-preview" aria-label="Font asset preview">
            Aa
          </div>
        )}
        <span className={`kind-chip kind-${asset.kind}`}>{asset.kind}</span>
      </div>
      <div className="asset-copy">
        <strong title={asset.originalName}>{asset.displayName}</strong>
        <small>
          {formatBytes(asset.sizeBytes)}
          {duration ? ` · ${duration}` : ""}
          {asset.license ? ` · ${asset.license}` : ""}
        </small>
      </div>
      <div className="asset-actions">
        {onAdd && asset.kind !== "font" && (
          <button className="small-action" onClick={onAdd}>
            Add to project
          </button>
        )}
        {onDelete && (
          <button
            className="icon-action"
            onClick={onDelete}
            aria-label={`Delete ${asset.displayName}`}
          >
            Delete
          </button>
        )}
      </div>
    </article>
  );
}

function ProjectScreen({
  projectId,
  onBack,
  onOpenQueue,
}: {
  projectId: string;
  onBack: () => void;
  onOpenQueue: () => void;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(1);
  const project = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api<Project>(`/projects/${projectId}`),
  });
  const assets = useQuery({
    queryKey: ["assets", page, "project"],
    queryFn: () => api<Page<Asset>>(`/assets?page=${page}&pageSize=12`),
  });
  const versions = useQuery({
    queryKey: ["versions", projectId],
    queryFn: () =>
      api<Page<ProjectVersion>>(
        `/projects/${projectId}/versions?page=1&pageSize=8`,
      ),
  });
  const saveName = useMutation({
    mutationFn: (nextName: string) =>
      api<Project>(`/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nextName }),
      }),
    onSuccess: async (updated) => {
      await queryClient.setQueryData(["project", projectId], updated);
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      setEditing(false);
      setNotice("Project name updated.");
    },
  });
  const saveVersion = useMutation({
    mutationFn: (manifest: Manifest) =>
      api<ProjectVersion>(
        `/projects/${projectId}/versions`,
        jsonBody({ manifest }),
      ),
    onSuccess: async (version) => {
      await queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      await queryClient.invalidateQueries({
        queryKey: ["versions", projectId],
      });
      setNotice(`Saved project version ${version.version}.`);
    },
  });
  const removeProject = useMutation({
    mutationFn: () => api(`/projects/${projectId}`, { method: "DELETE" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      onBack();
    },
  });
  const queueRender = useMutation({
    mutationFn: (profile: "preview" | "final") => {
      const versionId = project.data?.latestVersion?.id;
      if (!versionId)
        throw new Error("This project has no saved version to render");
      return api<RenderJob>(
        "/render-jobs",
        jsonBody({ projectVersionId: versionId, profile }),
      );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["render-jobs"] });
      onOpenQueue();
    },
  });
  const currentManifest = project.data?.latestVersion?.manifest;
  const usedAssets = useMemo(
    () =>
      new Set(
        (currentManifest?.tracks ?? []).flatMap((track) =>
          [track.assetId, track.fontAssetId].filter((id): id is string =>
            Boolean(id),
          ),
        ),
      ),
    [currentManifest],
  );

  const addAsset = (asset: Asset) => {
    if (!currentManifest) return;
    if (usedAssets.has(asset.id)) {
      setNotice(`${asset.displayName} is already in this version.`);
      return;
    }
    const durationFrames = currentManifest.composition.durationFrames;
    const common = {
      id: crypto.randomUUID(),
      zIndex: currentManifest.tracks.length,
      startFrame: 0,
      durationFrames,
    };
    let track: ManifestTrack;
    if (asset.kind === "audio") {
      track = {
        ...common,
        type: "audio",
        assetId: asset.id,
        sourceStartFrame: 0,
        gain: 1,
        fadeInFrames: 0,
        fadeOutFrames: 0,
      };
    } else {
      track = {
        ...common,
        type: asset.kind,
        assetId: asset.id,
        sourceStartFrame: 0,
        fit: "cover",
        transform: { x: 0, y: 0, scale: 1, rotation: 0 },
        effects: [],
      };
    }
    saveVersion.mutate({
      ...currentManifest,
      tracks: [...currentManifest.tracks, track],
    });
  };

  if (project.isLoading)
    return <section className="page-state">Loading project…</section>;
  if (project.error || !project.data)
    return (
      <section className="page-state">
        <InlineError
          error={project.error ?? new Error("Project was not found")}
        />
        <button className="secondary" onClick={onBack}>
          Back to library
        </button>
      </section>
    );
  const current = project.data;

  return (
    <section className="project-screen">
      <div className="project-heading">
        <div>
          <button className="back-link" onClick={onBack}>
            ← All projects
          </button>
          {editing ? (
            <form
              className="rename-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (name.trim()) saveName.mutate(name.trim());
              }}
            >
              <label className="sr-only" htmlFor="rename-project">
                Project name
              </label>
              <input
                id="rename-project"
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoFocus
              />
              <button
                className="primary"
                disabled={!name.trim() || saveName.isPending}
              >
                Save
              </button>
            </form>
          ) : (
            <h1>{current.name}</h1>
          )}
          <p>
            Vertical video · Version {current.latestVersion?.version ?? 1} ·
            Saved on this device
          </p>
        </div>
        <div className="project-heading-actions">
          <button
            className="secondary"
            onClick={() => queueRender.mutate("preview")}
            disabled={queueRender.isPending}
          >
            Queue preview
          </button>
          <button
            className="primary"
            onClick={() => queueRender.mutate("final")}
            disabled={queueRender.isPending}
          >
            Queue final export
          </button>
          {!editing && (
            <button
              className="secondary"
              onClick={() => {
                setName(current.name);
                setEditing(true);
              }}
            >
              Rename
            </button>
          )}
          <button
            className="icon-action"
            onClick={() => {
              if (window.confirm(`Delete “${current.name}” and its snapshots?`))
                removeProject.mutate();
            }}
          >
            Delete project
          </button>
        </div>
      </div>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {saveVersion.error && (
        <p className="form-error" role="alert">
          {saveVersion.error.message}
        </p>
      )}
      {removeProject.error && (
        <p className="form-error" role="alert">
          {removeProject.error.message}
        </p>
      )}
      {queueRender.error && (
        <p className="form-error" role="alert">
          {queueRender.error.message}
        </p>
      )}

      <div className="project-workspace">
        <div className="project-main-column">
          <section className="project-panel">
            <div className="panel-heading">
              <div>
                <h2>Current version</h2>
                <p>Each save creates an immutable snapshot.</p>
              </div>
              <span className="version-pill">
                V{current.latestVersion?.version ?? 1}
              </span>
            </div>
            {current.latestVersion?.manifest.tracks.length ? (
              <div className="project-track-list">
                {current.latestVersion.manifest.tracks.map((track) => {
                  const asset = assets.data?.items.find(
                    (item) => item.id === track.assetId,
                  );
                  return (
                    <div className="track-row" key={track.id}>
                      <span className={`track-dot track-${track.type}`} />
                      <div>
                        <strong>
                          {track.type === "text"
                            ? String(track.content ?? "Text")
                            : (asset?.displayName ?? `${track.type} asset`)}
                        </strong>
                        <small>
                          {track.type} ·{" "}
                          {Math.round(
                            (track.durationFrames as number) /
                              current.latestVersion!.manifest.composition.fps,
                          )}{" "}
                          sec
                        </small>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="project-empty">
                <span className="film-icon">▶</span>
                <strong>Your first shot goes here.</strong>
                <span>Add a video or image from your local media library.</span>
              </div>
            )}
          </section>

          <section className="project-panel">
            <div className="panel-heading">
              <div>
                <h2>Choose media</h2>
                <p>Add local assets to this project version.</p>
              </div>
            </div>
            {assets.error ? (
              <InlineError error={assets.error} />
            ) : assets.data?.items.filter((asset) => asset.kind !== "font")
                .length ? (
              <div className="asset-grid project-asset-grid">
                {assets.data.items
                  .filter((asset) => asset.kind !== "font")
                  .map((asset) => (
                    <AssetCard
                      key={asset.id}
                      asset={asset}
                      onAdd={() => addAsset(asset)}
                    />
                  ))}
              </div>
            ) : (
              <p className="muted">
                Import video, image, or audio in the library to use it here.
              </p>
            )}
            {assets.data && (
              <Pagination
                page={page}
                pageSize={12}
                total={assets.data.total}
                onPage={setPage}
              />
            )}
          </section>
        </div>
        <aside className="project-side-column">
          <section className="project-panel version-panel">
            <div className="panel-heading">
              <div>
                <h2>Version history</h2>
                <p>Saved project snapshots</p>
              </div>
            </div>
            {versions.data?.items.map((version) => (
              <div className="version-row" key={version.id}>
                <strong>Version {version.version}</strong>
                <small>{new Date(version.createdAt).toLocaleString()}</small>
                <span>{version.manifest.tracks.length} tracks</span>
              </div>
            ))}
            {versions.error && <InlineError error={versions.error} />}
          </section>
          <section className="project-panel project-info">
            <h2>Project details</h2>
            <dl>
              <dt>Canvas</dt>
              <dd>360 × 640 preview</dd>
              <dt>Frame rate</dt>
              <dd>
                {current.latestVersion?.manifest.composition.fps ?? 30} fps
              </dd>
              <dt>Length</dt>
              <dd>
                {(
                  (current.latestVersion?.manifest.composition.durationFrames ??
                    450) /
                  (current.latestVersion?.manifest.composition.fps ?? 30)
                ).toFixed(0)}{" "}
                seconds
              </dd>
            </dl>
          </section>
        </aside>
      </div>
    </section>
  );
}

function RenderQueueScreen() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("");
  const [live, setLive] = useState(false);
  const [actionError, setActionError] = useState("");
  const jobs = useQuery({
    queryKey: ["render-jobs", statusFilter],
    queryFn: () =>
      api<Page<RenderJob>>(
        `/render-jobs?page=1&pageSize=50${statusFilter ? `&status=${statusFilter}` : ""}`,
      ),
    refetchInterval: 2500,
  });
  useEffect(() => {
    const socket = io(API_ORIGIN, { transports: ["websocket", "polling"] });
    const refresh = () =>
      void queryClient.invalidateQueries({ queryKey: ["render-jobs"] });
    socket.on("connect", () => {
      setLive(true);
      refresh();
    });
    socket.on("disconnect", () => setLive(false));
    socket.on("render.progress", refresh);
    socket.on("render.status", refresh);
    return () => {
      socket.disconnect();
    };
  }, [queryClient]);
  const cancel = useMutation({
    mutationFn: (jobId: string) =>
      api<RenderJob>(`/render-jobs/${jobId}/cancel`, { method: "POST" }),
    onSuccess: async () => {
      setActionError("");
      await queryClient.invalidateQueries({ queryKey: ["render-jobs"] });
    },
    onError: (error: Error) => setActionError(error.message),
  });
  const retry = useMutation({
    mutationFn: (jobId: string) =>
      api<RenderJob>(`/render-jobs/${jobId}/retry`, { method: "POST" }),
    onSuccess: async () => {
      setActionError("");
      await queryClient.invalidateQueries({ queryKey: ["render-jobs"] });
    },
    onError: (error: Error) => setActionError(error.message),
  });

  return (
    <section className="queue-screen">
      <div className="queue-heading">
        <div>
          <div className="eyebrow">LOCAL RENDER WORKER</div>
          <h1>Render queue</h1>
          <p>
            Jobs run one at a time. Progress is saved locally and reconnects
            automatically.
          </p>
        </div>
        <span
          className={`queue-connection ${live ? "connected" : "polling"}`}
          role="status"
        >
          <i /> {live ? "Live updates" : "Polling for updates"}
        </span>
      </div>
      <div className="queue-toolbar">
        <label htmlFor="render-filter">Filter jobs</label>
        <select
          id="render-filter"
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value)}
        >
          <option value="">All jobs</option>
          <option value="QUEUED">Queued</option>
          <option value="PREPARING">Preparing</option>
          <option value="RENDERING">Rendering</option>
          <option value="VALIDATING">Validating</option>
          <option value="COMPLETED">Completed</option>
          <option value="FAILED">Failed</option>
          <option value="CANCELLED">Cancelled</option>
        </select>
        <button
          className="secondary"
          onClick={() => void jobs.refetch()}
          disabled={jobs.isFetching}
        >
          {jobs.isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {actionError && (
        <p className="form-error" role="alert">
          {actionError}
        </p>
      )}
      {jobs.isLoading ? (
        <p className="muted">Loading render jobs…</p>
      ) : jobs.error ? (
        <InlineError error={jobs.error} />
      ) : jobs.data?.items.length ? (
        <div className="render-job-list">
          {jobs.data.items.map((job) => (
            <article className="render-job-card" key={job.id}>
              <div className="render-job-title">
                <div>
                  <strong>{job.projectName}</strong>
                  <small>
                    Version {job.versionNumber} · {job.profile} · Attempt{" "}
                    {job.attemptCount || "waiting"}
                  </small>
                </div>
                <span
                  className={`job-status status-${job.status.toLowerCase()}`}
                >
                  {job.status}
                </span>
              </div>
              <progress
                max={1}
                value={job.progress}
                aria-label={`Progress ${job.projectName}`}
              />
              <div className="render-job-meta">
                <span>{Math.round(job.progress * 100)}% complete</span>
                <span>Queued {new Date(job.createdAt).toLocaleString()}</span>
              </div>
              {job.cancelRequested &&
                !["CANCELLED", "FAILED", "COMPLETED"].includes(job.status) && (
                  <p className="muted" role="status">
                    Cancellation requested…
                  </p>
                )}
              {job.error && (
                <p className="job-error" role="alert">
                  <b>{job.error.code}</b> · {job.error.message}
                </p>
              )}
              {job.attempts.length > 1 && (
                <details className="attempt-history">
                  <summary>{job.attempts.length} attempts</summary>
                  {job.attempts.map((attempt) => (
                    <div key={attempt.id}>
                      Attempt {attempt.number}: {attempt.status}{" "}
                      {attempt.error ? `· ${attempt.error.code}` : ""}
                    </div>
                  ))}
                </details>
              )}
              <div className="render-job-actions">
                {job.status === "QUEUED" ||
                ["PREPARING", "RENDERING", "VALIDATING"].includes(
                  job.status,
                ) ? (
                  <button
                    className="small-action"
                    onClick={() => cancel.mutate(job.id)}
                    disabled={cancel.isPending}
                  >
                    Cancel render
                  </button>
                ) : null}
                {job.status === "FAILED" && !job.export && (
                  <button
                    className="small-action"
                    onClick={() => retry.mutate(job.id)}
                    disabled={retry.isPending}
                  >
                    Retry render
                  </button>
                )}
                {job.export && (
                  <a
                    className="primary button-link"
                    href={`${API_ORIGIN}${job.export.downloadUrl}`}
                  >
                    Download MP4 · {formatBytes(job.export.sizeBytes)}
                  </a>
                )}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-card queue-empty">
          <div className="film-icon" aria-hidden="true">
            <span>▶</span>
          </div>
          <h3>No render jobs yet.</h3>
          <p>Open a project and queue a preview or final export.</p>
        </div>
      )}
    </section>
  );
}

function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages < 2) return null;
  return (
    <nav className="pagination" aria-label="Library pages">
      <button
        className="secondary"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        Previous
      </button>
      <span>
        Page {page} of {pages}
      </span>
      <button
        className="secondary"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
      >
        Next
      </button>
    </nav>
  );
}

function InlineError({ error }: { error: Error }) {
  return (
    <p className="inline-error" role="alert">
      {error.message || "The local API could not complete this request."}
    </p>
  );
}
