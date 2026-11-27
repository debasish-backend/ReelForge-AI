# ReelForge AI

Local-first faceless short-form video studio. The foundation, core renderer, persistent projects and media library are implemented.

## Prerequisites

- Windows 11, Git, Node.js 24 LTS, pnpm 10, Python 3.12 and uv
- FFmpeg and ffprobe available on `PATH` (FFmpeg must include libx264, AAC, drawtext, FreeType and HarfBuzz)
- Internet access for first dependency installation only

No Docker, GPU, Redis or paid service is required. Services bind to `127.0.0.1`.

## Setup and launch (PowerShell)

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1
```

Setup can target a separate environment file and absolute data root for an isolated install or QA run: `scripts\setup.ps1 -EnvironmentPath <config-file> -StorageRoot <absolute-path>`. Launch and stop that instance with the same `-EnvironmentPath <config-file>` argument. The launcher serves the built production web bundle on loopback. It never removes the configured data root; see the [user manual](docs/USER-MANUAL.md) for backup and uninstall steps.

Open http://127.0.0.1:5173. Stop services with `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop.ps1`. Runtime files, local token and SQLite database are kept under the ignored `storage/` folder; `.env` is local and ignored.

Default ports: web 5173, API 3000, worker 8001. Health endpoints: `/api/v1/health` and `/health` respectively.

## Development and verification

```powershell
corepack pnpm dev
corepack pnpm build
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test
uv run --directory services/media-engine uvicorn reelforge_worker.main:app --host 127.0.0.1 --port 8001
uv run --directory services/media-engine pytest -q
uv run --directory services/media-engine ruff check .
```

`pnpm dev` starts the web and API development servers. The PowerShell start script launches all three services together.

The canonical v1 manifest is `packages/render-schema/manifest.schema.json`; Python worker validation uses strict Pydantic models. The sample fixture is `templates/sample-manifest.json`.

## Phase 02 rendering

Setup installs pinned Fontsource Noto Sans Latin, Devanagari and Odia subsets and merges them into an ignored local TTF under `storage/fonts/`, preserving each OFL license alongside it. Text is rasterized into transparent layers with FFmpeg drawtext and HarfBuzz shaping. Pillow measures and wraps lines; the worker checks glyph coverage and fails clearly when a font or shaping-capable FFmpeg build is unavailable.

The worker accepts a `RenderRequest` containing a v1 manifest, a `preview` or `final` profile, and an immutable `resolvedAssets` map keyed by asset UUID. Each resolved reference has a storage-relative path and SHA-256 checksum. Visual/audio inputs must live under `storage/assets/`; font inputs must live under `storage/fonts/`. Absolute paths and traversal are rejected. Without visual tracks, a generated `testsrc2` background is used. Preview output is 360x640; final output is 1080x1920. Both preserve manifest frame rate and frame count.

Authenticated loopback endpoints are `POST /internal/render`, `GET /internal/render/{jobId}` and `POST /internal/render/{jobId}/cancel`. HTTP and CLI requests are capped at 2 MiB. The worker runs one render at a time, records atomic status snapshots under `storage/jobs/`, and writes validated H.264/yuv420p MP4s under `storage/exports/`. The standalone CLI reads the same JSON request from stdin and derives its output path from a UUID:

```powershell
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Get-Content -Raw -Encoding UTF8 .\render-request.json | uv run --directory services/media-engine reelforge-worker render --job-id 018f7f5a-3b2c-7abc-8def-0123456789ab
```

Node/API dispatch and editor UI are not wired to this worker route in Phase 02; this phase implements the worker contract and rendering pipeline.

## Projects and media library (Phase 03)

The web app opens a persistent library at `/` and project workspaces at `/projects/<project-id>`. Projects can be created, searched, renamed and reopened. Adding compatible media to a project creates an immutable manifest snapshot; snapshots retain their referenced assets and appear in version history.

Import video, image, audio and font files from the library. The API streams bounded uploads into controlled local storage, checks file content, records SHA-256 and media metadata, creates thumbnails, and stores optional license/source details. Duplicate content is deduplicated. Video and audio playback use browser-native controls; asset content responses support HTTP byte ranges for seeking. Assets referenced by a project version cannot be deleted until that project is deleted.

The local API routes are under `/api/v1`: project list/create/get/update/delete and version routes use `/projects`; asset list/import/get/update/delete and content/thumbnail routes use `/assets`. The import endpoint accepts raw `application/octet-stream` bodies with `kind`, `name`, and optional `license`/`source` query parameters. The UI handles this request format. Pagination is available on project, asset and version lists.

Phase 03 does not yet dispatch a saved project version to the rendering worker. That project-to-render integration is outside this phase.

## Render queue (Phase 04)

From a project, choose **Queue preview** or **Queue final export**. The API captures the selected immutable project version, verifies each local asset path and size, and stores its checksum and relative path with a durable SQLite queue record. One local worker slot claims jobs transactionally; a queued job waits until that slot is free. Progress and status are stored in SQLite, polled by the UI, and broadcast as Socket.IO `render.progress` and `render.status` events. Polling remains the fallback and REST remains the source of truth.

The queue screen at `/renders` shows status, progress, attempts and errors. It supports queued/active cancellation, explicit retry after failure, and verified MP4 downloads. A completed export is recorded only after the worker reports completion and the API verifies the attempt-derived output path, codec, pixel format, dimensions, duration, audio stream and checksum. Downloads support byte ranges.

Queue API routes under `/api/v1/render-jobs` are `GET` (paginated list), `POST` (queue a project version), `GET /:jobId`, `POST /:jobId/cancel`, `POST /:jobId/retry`, and `GET /:jobId/export`. Retries create a new UUID attempt; the worker accepts the attempt UUID as an idempotency key. API restart reconciles active jobs with the worker and does not start a second attempt when a worker status is still available. Interrupted worker jobs are marked failed by worker recovery and can be retried explicitly.

The queue allows one active render. The default timeout is 16 minutes (`RENDER_TIMEOUT_MS` can be set between 1 minute and 3 hours); FFmpeg worker execution keeps its own 15-minute bound. Both API and worker continue to bind only to loopback.

## Content and stock discovery (Phase 08)

Open **Ideas & stock** from the top navigation. Manual content drafts work offline and are saved locally in SQLite. Drafts include a hook, timed scenes, on-screen text, visual keywords, caption and hashtags; all fields remain editable. Optional generation supports local Ollama (`OLLAMA_MODEL`, with Ollama running on `127.0.0.1:11434`) and an OpenAI-compatible Chat Completions endpoint (`AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`); for example, use `https://api.openai.com/v1` as `AI_BASE_URL`. Provider keys are read only by the API process and are never returned to the browser. AI requests time out after 30 seconds, accept at most two generation attempts, and validate strict structured JSON before persistence. Do not put credentials in browser requests or commit `.env`.

Pexels search is optional and requires `PEXELS_API_KEY`. Search results are cached locally for 24 hours and cache misses are capped at 200 per hour; the API also honors provider rate-limit and reset headers and reports HTTP 429 responses. It validates each media URL and redirect against the approved Pexels image/video hosts, bounds downloads to 100 MiB and two minutes, then uses the normal asset probe/import pipeline. Imported asset source/license metadata includes the contributor and Pexels page. The UI links Pexels and credits the photographer; attribution is encouraged by Pexels even though its license does not require it. Review the [Pexels API guidelines](https://www.pexels.com/api/documentation/) and [Pexels license](https://www.pexels.com/license/) for current terms. No social scraping is performed.

## Batch studio (Phase 09)

Open **Batch studio** in the top navigation to import a CSV or JSON batch of up to 100 reels. Preview reports valid rows, actionable row errors, the rule-based template choice and scene frame timing before a draft is saved. CSV supports `topic`, `language`, `hook`, `caption`, `hashtags`, `template`, `durationSeconds`, and up to twelve `scene_N_text`, `scene_N_duration_seconds`, `scene_N_visual_keywords`, and `scene_N_asset_id` columns. JSON accepts an array or `{ "items": [...] }`; rows can include `scenes` with text, optional duration/keywords and a local asset ID. Local image/video IDs can assign scene visuals, and an imported font asset ID can select the caption font.

Saved drafts remain editable and are not rendered until valid rows are selected and **Queue selected reels** is pressed. Rendering uses the existing single-slot render queue. Optional Ollama/OpenAI-compatible scene suggestions use the configured Phase 08 provider; suggestions stay in review until saved. Failed reels can be retried, queued work can be cancelled, and each completed reel has its own MP4 and `reel-<reelId>-captions.srt` download. Batch imports are capped at 1 MiB of content and 100 rows. The batch API accepts JSON bodies up to 2 MiB; provider credentials remain server-side.

## Publishing planner and analytics (Phase 10)

Open **Content planner** to plan a seven-day week. Create one calendar entry for each platform version, edit its caption and hashtags independently, link it to a completed render and select an imported PNG/JPEG/WebP cover. Entries move from **Draft** to **Ready** only with a completed MP4 and cover. After you post manually, set **Published manually** and enter the public URL; ReelForge never posts automatically.

For published entries, enter reach, watch time in seconds, saves, shares and followers gained when the platform reports them. Leave unavailable values blank. The dashboard shows each total only from reported values, includes the number of posts with data, and computes follower conversion only when both reach and followers are known. Export the visible week to CSV or download a ready post’s ZIP bundle containing `reel.mp4`, `caption.txt` with hashtags, the selected cover image and `post.json` metadata. Calendar entries retain references to the render and cover so those assets cannot be deleted while they are in use.

## Performance and reliability (Phase 11)

Open **Diagnostics** in the top navigation to check storage, SQLite, queue state, worker availability, FFmpeg encoder smoke-test results and proxy-cache usage. The screen also provides safe cleanup, a portable backup download and an explicit restore flow. Restore replaces the local SQLite database and imported media folders; it accepts a validated ReelForge `.tar.gz` backup and requires typing `RESTORE` in the UI. Keep the archive outside the storage folder.

Video imports generate a 360x640 preview proxy keyed by the media SHA-256. The API caps the proxy cache at 500 files/2 GiB and falls back to the original video if proxy generation fails. Renders check free disk space before work, use bounded FFmpeg/filter threads, and select `h264_qsv` only when a real encoder smoke encode succeeds; otherwise they use the tested `libx264` CPU path. Logs are structured JSON and avoid credentials and user-provided paths.

Run a real local synthetic preview and 1080p benchmark (5–60 seconds per profile) with:

```powershell
$env:STORAGE_ROOT = (Resolve-Path .\storage).Path
uv run --directory services/media-engine python scripts/benchmark_render.py --duration-seconds 5
```

The benchmark reports observed wall time, output size, encoder peak working set, encoder selection and disk-space readings, then removes its generated exports. Results depend on the local FFmpeg build and hardware; the status record includes the actual five-second run made for this phase.

## Release and QA (Phase 12)

See the [user manual](docs/USER-MANUAL.md), [troubleshooting guide](docs/TROUBLESHOOTING.md), [architecture notes](docs/ARCHITECTURE.md), [API reference](docs/API.md), [third-party notices](docs/THIRD-PARTY-NOTICES.md), [sample project](samples/README.md) and [release checklist](docs/RELEASE-CHECKLIST.md). `scripts/start.ps1` builds then serves the production frontend with the API and worker. `scripts/stop.ps1` verifies recorded process identity and preserves the configured storage root. `scripts/setup.ps1` can be repeated and supports an isolated storage root.
