# ReelForge AI implementation status

Last updated: 2026-11-26
Current phase: 05 — Visual editor
Overall state: Phases 01–05 implemented and locally verified on Windows. Stop at the Phase 05 boundary. Phase 03's interactive browser seek remains unverified; its HTTP byte-range behavior is covered by integration tests.

## Architecture decisions

- pnpm workspace with React/Vite frontend, NestJS API, Prisma SQLite persistence, and a separately run FastAPI/Pydantic worker. Services bind to IPv4 loopback.
- `packages/render-schema/manifest.schema.json` remains canonical for render manifest v1. Worker requests pair a strict manifest with a preview/final profile and UUID-keyed asset references containing controlled relative paths and SHA-256 checksums.
- The worker independently enforces the configured storage root, file size limits, checksums, and ffprobe content checks. It accepts no arbitrary output path or remote URL.
- Worker jobs run one at a time. FFmpeg is launched with argument arrays, two encoder threads, a 15-minute timeout and a worker-owned process handle. Job status is atomically replaced in `storage/jobs/`; outputs are validated before atomic rename into `storage/exports/`.
- Noto Sans Latin, Devanagari and Odia subsets are pinned through Fontsource packages and merged locally with fontTools. OFL license copies accompany the generated ignored TTF. Pillow's Windows wheel has RAQM disabled, so FFmpeg drawtext with detected HarfBuzz support shapes text; font coverage is checked before rendering.
- FFmpeg's synthetic `testsrc2` background supports offline fixture rendering when a project has no visual tracks. Output profiles are fixed at 360x640 preview and 1080x1920 final; input manifest frame timing and FPS are preserved.
- Node owns render queue claims and transitions in SQLite. A unique `workerSlot` constraint and conditional transactional claim enforce a single active render. Each claim creates a UUID attempt ID used as the worker's idempotency key.
- Queue requests persist the immutable manifest and asset checksum/path snapshot. The API reconciles active attempts against the worker after restart; worker progress remains the source for API progress, which is persisted and broadcast over Socket.IO.
- Completed exports are recorded only after verifying the attempt-derived path, file containment, MP4 codec/pixel format, requested dimensions/duration/audio and SHA-256. A unique job/export constraint prevents duplicate export records.

## Phase 01 completed

- Added pnpm workspace, shared TypeScript health/error contracts, uv-locked Python worker, strict shared render manifest schema, matching Pydantic validation, and example valid/invalid manifests.
- Added React/Vite shell, NestJS health API, Prisma SQLite `Project`/`ProjectVersion` initial migration, loopback service scripts, local token and ignored runtime storage.
- Added Windows CI and setup/start/stop PowerShell scripts; CI now checks the locked uv install and worker lint/tests.
- Verified clean builds/type checks/lint/tests, SQLite migration/reconnect persistence, service startup and health, strict manifest behavior, worker auth/path containment, and synthetic FFmpeg/ffprobe generation.

## Phase 02 completed

- Implemented worker CLI: `reelforge-worker render --job-id <UUID>` consumes at most 2 MiB of JSON on stdin, uses the same renderer as the HTTP API, and derives output paths from the job UUID.
- Implemented authenticated `POST /internal/render` (202), `GET /internal/render/{jobId}`, and `POST /internal/render/{jobId}/cancel`. Jobs expose monotonic progress and atomic status files; worker restart marks interrupted jobs failed instead of duplicating them.
- Implemented bounded, argument-array FFmpeg and ffprobe execution; synthetic background; video loop/image still inputs; cover/contain crop and scale; brightness/contrast/saturation; text compositing; text fade/pop; optional audio trim/gain/fades/AAC mix; H.264/yuv420p faststart MP4; timeout, cancellation, temporary cleanup, probe validation and atomic output rename.
- Implemented safe-area placement and text wrapping into transparent text layers. Font glyph coverage is checked; unsupported font files, missing assets, missing glyphs, unavailable HarfBuzz shaping, invalid manifests and corrupt media return stable error codes/messages.
- Added actual verified Noto Sans OFL font bundle generation to setup and retained the font licenses in ignored runtime storage.
- Actual CLI renders saved in ignored `storage/exports/` during verification: preview 360x640, 30 fps, 450 frames, 15 seconds, H.264/yuv420p; final 1080x1920 with matching FPS, frames and duration. Extracted and visually inspected a preview frame containing Hindi and Odia text; glyphs were visible and shaped, including the two-line layout.
- The sample screen, render schema, database and API behavior from Phase 01 remain unchanged; all prior workspace checks were rerun.

## Phase 03 completed

- Added SQLite migrations for persistent assets and immutable asset-to-project-version usage references. Project CRUD, pagination/search, version listing and snapshot creation are implemented in the loopback API.
- Added media import for video, image, audio and font files. Uploads stream to a controlled temporary file with kind-specific size limits, sanitized display names, content probing/validation, SHA-256 deduplication, local thumbnails and metadata. License and source fields can be stored and edited.
- Added paginated asset listing/filtering, safe metadata updates, controlled thumbnail/content serving, HTTP byte-range support for media seeking, and deletion rules that reject referenced media. Stored paths are generated from IDs and checked against configured storage roots.
- Added persistent project and asset library screens. Users can create, search, rename and reopen projects; import/filter/delete media; view media metadata and playback; add compatible assets to a new immutable project snapshot; and inspect version history.
- Added isolated SQLite/FFmpeg integration coverage for generated MP4/PNG/WAV/TTF fixtures, imports and deduplication, pagination, thumbnails, byte-range responses, invalid/traversal uploads, manifest validation, version history, reference-safe deletion, project persistence across API restart and cleanup.
- Preserved the canonical Phase 02 render manifest and renderer contract. Phase 03 stores immutable snapshots and their referenced assets; Phase 04 dispatches those snapshots through the durable queue.

## Phase 04 completed

- Added Prisma migrations and models for `RenderJob`, `RenderAttempt`, `RenderJobAsset` and immutable `Export` records. Jobs retain the selected manifest, profile, resolved local asset paths/checksums, progress sequence, attempt count, cancellation state and stable errors.
- Implemented FIFO transactional queue claims with a unique `workerSlot`, one dispatcher loop, bounded worker polling/dispatch, loopback-only worker URLs, configurable render timeout, worker-down retry of the same attempt, and Node/API restart reconciliation.
- Added `POST/GET /api/v1/render-jobs`, pagination/status filtering, `POST /:id/cancel`, explicit `POST /:id/retry`, and ranged `GET /:id/export`. Retry creates a fresh attempt UUID; export paths are derived from that attempt and never accepted from user input.
- Updated the worker to accept `Idempotency-Key` attempt UUIDs. It hashes the canonical request, returns the durable status for identical retries, rejects request changes for a used attempt ID, protects orphaned attempt output paths, and preserves the request hash in atomic status files. Worker restart turns interrupted attempts into `WORKER_RESTARTED` failures rather than rendering them again.
- Added actual Socket.IO `render.progress` and `render.status` events. The UI's `/renders` screen shows persisted status/progress, attempt history and errors; it has cancellation, explicit retry and export download controls. It polls REST on a timer and refreshes on socket events/reconnect.
- Project screens can queue preview/final jobs from an immutable version. Referenced assets remain protected while a job is queued, active or retryable, then are released after completion/cancellation.
- Added real-worker integration tests using temporary SQLite/storage roots and synthetic FFmpeg output for sequential jobs, MP4 verification/download ranges, API restart/reconciliation, Socket.IO events, queued/active cancellation, explicit retries, timeout handling and asset retention. Added worker idempotency and interrupted-status recovery tests.

## Phase 05 completed

- Replaced the project snapshot-only view with an editable visual studio: media bin, 9:16 canvas preview, inspector, transport and multitrack timeline. The project view retains project rename/delete, asset browsing, version history and existing render queue integration.
- Added editor operations for adding media/text tracks, selection, drag positioning, trim handles, frame snapping, split, layer ordering, timing and typography controls, fit/scale/effects, sequence FPS/duration, text animation, audio gain/fades and playback/seek.
- Added keyboard controls for undo/redo, delete, play/pause, split and frame stepping. Controls expose accessible labels and the workspace adapts for narrower screens.
- Added immutable version autosave with a debounce, expected-latest-version compare-and-swap at the API, and a recoverable conflict flow to save edits as a new version or reload the latest version. Preview/export queue actions wait for the latest save.
- Added editor-model unit tests and an Edge Playwright workflow covering media import to timeline, trim by pointer, text editing, undo/redo, split, playback, autosave, reopen, preview and final queue action.
- Added an FFmpeg integration fixture that renders an editor manifest through the actual worker and checks extracted frames for text visibility only during its track interval and at the expected canvas position.
- Browser canvas text anchoring mirrors the worker's safe-area placement rules. Visual transforms/effects and audio fades are reflected in the local browser preview.

## Files created or changed in Phase 05

- Web editor: `apps/web/src/ui/VisualEditor.tsx`, `apps/web/src/ui/editor-model.ts`, `apps/web/src/ui/editor.css`, `apps/web/src/ui/App.tsx`.
- Web tests/config: `apps/web/src/ui/editor-model.test.ts`, `apps/web/src/ui/App.test.tsx`, `apps/web/e2e/editor.spec.ts`, `apps/web/playwright.config.ts`, `apps/web/run-e2e.mjs`, `apps/web/vite.config.ts`.
- API optimistic versioning: `apps/api/src/projects/projects.service.ts`, `apps/api/test/projects-assets.spec.ts`.
- Render parity fixture: `apps/api/test/render-queue.spec.ts`.
- Dependencies and docs/ignore rules: `apps/web/package.json`, root `package.json`, `pnpm-lock.yaml`, `.gitignore`, `docs/STATUS.md`.
- Browser automation uses pinned `@playwright/test@1.65.1` and installed Microsoft Edge; API/browser E2E fixtures use isolated test state. Runtime app storage was not migrated or changed during Phase 05 verification.

## Files created or changed in Phase 04

- API queue: `apps/api/src/render-queue/{render-job.schemas.ts,render-events.service.ts,render-queue.controller.ts,render-queue.module.ts,render-queue.service.ts}`; `apps/api/src/{main.ts,app.module.ts,assets/assets.service.ts}`.
- Database: `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261127000000_render_queue/migration.sql`.
- Tests: `apps/api/test/render-queue.spec.ts`, `apps/api/test/projects-assets.spec.ts`, `services/media-engine/tests/test_render.py`.
- Worker idempotency: `services/media-engine/reelforge_worker/{main.py,jobs.py,models.py}`.
- UI: `apps/web/src/ui/{App.tsx,App.test.tsx,styles.css}`.
- Dependencies/config/docs: `apps/api/package.json`, `apps/web/package.json`, `pnpm-lock.yaml`, `.env.example`, `README.md`, `docs/STATUS.md`.
- Phase 04 database, output clips and worker state were created only under ignored `storage/temp/phase04-*` roots and removed after tests. The normal local database was not migrated or opened.

## Files created or changed in Phase 03

- API: `apps/api/src/{api-exception.filter.ts,database.module.ts,app.module.ts,main.ts}`, `apps/api/src/projects/{project.schemas.ts,projects.controller.ts,projects.module.ts,projects.service.ts}`, and `apps/api/src/assets/{asset.schemas.ts,assets.controller.ts,assets.module.ts,assets.service.ts}`.
- Database: `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261126020000_projects_assets/migration.sql`.
- API integration tests: `apps/api/test/projects-assets.spec.ts`.
- Frontend: `apps/web/src/ui/App.tsx`, `apps/web/src/ui/App.test.tsx`, `apps/web/src/ui/styles.css`.
- Dependency locks/config: `apps/api/package.json`, `pnpm-lock.yaml`, `.github/workflows/ci.yml`.
- Documentation: `README.md`, `docs/STATUS.md`.
- Verification fixtures and database were generated under ignored `storage/temp/` and removed by the integration test. Existing user storage and database were not opened or modified by Phase 03 verification.

## Files created or changed in Phase 02

- Worker: `services/media-engine/reelforge_worker/{cli.py,font_setup.py,jobs.py,main.py,models.py,paths.py,renderer.py}`.
- Worker tests: `services/media-engine/tests/test_render.py`; existing manifest and FFmpeg fixture tests continue to run.
- Dependencies and setup: `services/media-engine/pyproject.toml`, `services/media-engine/uv.lock`, root `package.json`, `pnpm-lock.yaml`, `scripts/setup.ps1`, `.github/workflows/ci.yml`.
- Docs: `README.md`, `docs/STATUS.md`.
- Runtime-only, ignored outputs: generated Noto Sans TTF/license copies, MP4 acceptance renders, job snapshots and extracted preview frame under `storage/`.

## Verification results

Windows commands and results, 2026-11-26:

- `corepack pnpm install --frozen-lockfile` — passed with pnpm 10.26.0.
- `uv sync --locked --directory services/media-engine` — passed; worker package installed and CLI entry point available.
- `uv run --directory services/media-engine ruff check .` — passed.
- `uv run --directory services/media-engine pytest -q` — passed: 13 tests, including actual 15-second preview and final renders, AAC audio output, CLI stdin render, authenticated HTTP render/progress, active FFmpeg cancellation, request-size/JSON validation, traversal rejection, invalid manifest and missing-asset errors. One Starlette `BlockingPortal` deprecation warning remains.
- `corepack pnpm build` — passed for API, web, shared-types and render-schema.
- `corepack pnpm typecheck` — passed across all TypeScript workspaces.
- `corepack pnpm lint` — passed across all TypeScript workspaces.
- `corepack pnpm test` — passed: API 2, web 1, render-schema 2 (5 total).
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1` — passed; frozen installs, SQLite migration and OFL font bundle generation completed.
- `scripts/start.ps1` / `scripts/stop.ps1` — passed; all three services were healthy on loopback, and the worker reported both `rendererReady=true` and `textShapingReady=true`.
- HarfBuzz verification — installed FFmpeg reports `drawtext.text_shaping` and `--enable-libharfbuzz`; Pillow 13.0.0 on this Windows host reports RAQM unavailable, and the selected FFmpeg shaping path is used.
- Persistent CLI acceptance renders and ffprobe metadata:
  - Preview: H.264, yuv420p, 360x640, 30 fps, 450 frames, 15.0 seconds.
  - Final: H.264, yuv420p, 1080x1920, 30 fps, 450 frames, 15.0 seconds.
- Manually inspected `storage/temp/phase02-preview-frame.png`; Hindi and Odia text are visible and shaped, with no tofu glyph in the inspected frame.

Phase 03 Windows verification, 2026-11-26:

- `corepack pnpm install --frozen-lockfile` — passed with pnpm 10.26.0; lockfile is current.
- `corepack pnpm build` — passed for shared-types, render-schema, API and web production bundle.
- `corepack pnpm typecheck` — passed across all TypeScript workspaces.
- `corepack pnpm lint` — passed across all TypeScript workspaces after removing one unused import found by the first lint run.
- `corepack pnpm test` — passed: API 3 tests across 2 suites, web 2 tests, render-schema 2 tests (7 total).
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/projects-assets.spec.ts` — passed: 1 integration suite against a fresh isolated SQLite DB; generated video/image/audio/font fixtures and exercised API restart, media range delivery and project persistence.
- `uv run --directory services/media-engine pytest` — passed: 13 tests (including Phase 02 rendering and worker tests).
- `uv run --directory services/media-engine ruff check .` — passed.
- `corepack pnpm exec prettier --check <Phase 03 source, test and documentation files>` — passed; all matched files use Prettier style.
- Prisma `migrate deploy` completed in the isolated integration database with both foundation and Phase 03 migrations. The existing ignored user database was intentionally not modified.
- The Phase 03 integration test received a successful `206 Partial Content` response for the synthetic MP4 and validated its byte count. UI tests confirm the video uses native controls and the API-backed media URL. An end-to-end seek interaction in an actual browser could not be verified: the computer-use environment reported “The browser access host is unavailable.”

Phase 04 Windows verification, 2026-11-26:

- `corepack pnpm install --frozen-lockfile` — passed with pnpm 10.26.0 after adding pinned Socket.IO server/client dependencies.
- `corepack pnpm build` — passed for all TypeScript workspaces; API Nest build and Vite production bundle completed.
- `corepack pnpm typecheck` — passed across the TypeScript workspaces.
- `corepack pnpm lint` — passed across the TypeScript workspaces.
- `corepack pnpm test` — passed: API 6 tests across 3 suites; web 3 tests; render-schema 2 tests (11 total). The API render-queue suite starts a separate real FastAPI worker and FFmpeg renders.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand --detectOpenHandles test/render-queue.spec.ts` — passed: 3 integration tests, including actual Socket.IO progress/status delivery, sequential FFmpeg jobs, API restart, cancellation, retry, timeout and verified MP4 export/download.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/projects-assets.spec.ts` — passed: project/media integration verifies that queued jobs retain referenced assets until cancellation.
- `uv run --directory services/media-engine pytest -q` — passed: 14 tests, including worker attempt idempotency and recovery of an interrupted atomic status record after manager restart. One upstream Starlette/AnyIO deprecation warning remains.
- `uv run --directory services/media-engine ruff check .` — passed.
- `corepack pnpm exec prettier --write ...` — applied to Phase 04 TypeScript, TSX and CSS files; a follow-up formatting check is recorded below.
- Phase 04 test migrations were applied to fresh temporary SQLite databases. Existing `storage/database/reelforge.db` was not used or changed.
- Final Phase 04 rerun after reconciling this status document: `corepack pnpm build`, `corepack pnpm typecheck`, `corepack pnpm lint`, and `corepack pnpm test` all passed; the test command reported API 6, web 3, and render-schema 2 tests (11 total). `uv run --directory services/media-engine pytest -q` passed 14 tests and `uv run --directory services/media-engine ruff check .` passed. The Python run reported one upstream Starlette/AnyIO deprecation warning. Prettier check passed for changed TypeScript, TSX, CSS, README and status files. Corepack and uv caches were directed to workspace-local directories because the default user-profile cache paths are outside this environment's writable boundary.

Phase 05 Windows verification, 2026-11-26:

- `corepack pnpm test` — passed: API 7 tests across 3 suites (including real FFmpeg render-queue integration), web 7 tests, render-schema 2 tests (16 total).
- `corepack pnpm --filter @reelforge/web test:e2e` — passed: 1 Microsoft Edge workflow; dragged a timeline trim handle, edited text, exercised undo/redo/split/playback, waited for autosave, reopened the saved version and queued final export.
- `corepack pnpm build` — passed for all TypeScript workspaces; Nest API build and Vite production bundle completed.
- `corepack pnpm typecheck` — passed across all TypeScript workspaces.
- `corepack pnpm lint` — passed across all TypeScript workspaces.
- `uv run --directory services/media-engine pytest -q` — passed: 14 tests, including worker rendering; one upstream Starlette/AnyIO `BlockingPortal` deprecation warning remains.
- `uv run --directory services/media-engine ruff check .` — passed.
- `corepack pnpm install --frozen-lockfile` — passed; lockfile is current with pinned Playwright dependency.
- `corepack pnpm exec prettier --check <Phase 05 source, tests, configuration and docs>` — passed; `git diff --check` passed (Git emitted only its configured LF-to-CRLF notices).
- The render-queue suite generated and rendered a real synthetic fixture through FFmpeg and inspected extracted MP4 frames. The short red text fixture was absent before and after its configured interval and appeared inside its expected position bounds during that interval.
- The browser E2E uses mocked HTTP/socket API responses for deterministic UI workflow. API compare-and-swap and actual worker/render integration are covered by separate API integration tests. Test state is isolated; the default local DB and user assets were not modified.

## Phase 05 acceptance criteria

- Create/edit a reel using media and text controls, autosave it and reopen the saved version — PASS in the Edge workflow and component workflow; API persists immutable versions with optimistic conflict detection.
- Undo and redo timeline edits — PASS in editor model/component tests and Edge workflow.
- Preview playback and queue an export from the saved version — PASS in Edge workflow; queue/export backend remains covered by real API/worker tests.
- Compare editor placement and timing to an actual render — PASS for the generated text fixture: the browser helper mirrors worker safe-area placement rules; FFmpeg output frame checks verify its configured time interval and position.
- Main Playwright workflow — PASS in installed Microsoft Edge, 1 test.
- Workspace regression verification — PASS: build, typecheck, lint, 16 TypeScript tests, 14 Python tests and Ruff; see Phase 05 Windows verification.

## Phase 02 acceptance criteria

- Worker CLI and authenticated render/status/cancel endpoints — PASS; CLI and HTTP path each completed a real render.
- FFmpeg/ffprobe argument-array execution, progress parsing, bounded timeout, cleanup and atomic output validation/rename — PASS; render, progress and output checks are exercised.
- Real 15-second 1080x1920 final render — PASS; ffprobe confirmed H.264/yuv420p, exact dimensions, 30 fps, 450 frames and 15 seconds.
- Real 15-second 360x640 preview render — PASS; ffprobe confirmed H.264/yuv420p, exact dimensions, 30 fps, 450 frames and 15 seconds.
- Hindi/Odia shaping and visual inspection — PASS on current FFmpeg build with HarfBuzz; inspected saved preview frame.
- Invalid manifest and missing asset clear errors — PASS; invalid manifest is rejected as 422 and renderer reports `ASSET_INVALID` with missing asset ID.

## Phase 03 acceptance criteria

- Import synthetic media and persist metadata — PASS for generated video, image, audio and font fixtures, including probes, SHA-256 deduplication, thumbnail generation and license metadata.
- Reopen a project after an API restart — PASS against the temporary migrated SQLite database.
- Seek video in a browser — UNVERIFIED. The media endpoint returned valid byte-range responses and UI tests cover native video controls; browser access was unavailable, and the fallback Chrome UI session timed out awaiting computer-use approval.
- Reject traversal and invalid uploads — PASS for unsafe names, corrupt video and invalid font content.
- Prevent deletion of referenced assets — PASS; deletion is rejected while a project version references the asset and succeeds after the project is removed.
- Phase integration tests — PASS, including fresh temporary database migrations and cleanup.

## Phase 04 acceptance criteria

- Two jobs execute sequentially — PASS; the live worker integration rendered and verified two separate preview MP4s in order.
- Progress survives reconnect — PASS; API was closed while a real render remained active, then reopened and reconciled the same attempt from SQLite and worker status.
- Socket.IO progress/status events and polling fallback — PASS; the integration test received real `render.progress`/`render.status` events; the UI test verifies query-driven queue refresh and real status/download rendering.
- Cancel queued and active jobs — PASS; queued cancellation released its asset references, and active cancellation stopped the worker without creating an export.
- Simulate worker failure and restart — PASS at the persisted-status recovery boundary; a second `JobManager` process instance converts a saved active attempt to `WORKER_RESTARTED` and returns that same failure for an idempotent request. A forced OS-level worker kill during FFmpeg was not run.
- Explicit retry — PASS; a worker-rejected render was retried as a new attempt ID, and remained failed without recording an export.
- No duplicate exports or false completed states — PASS; successful jobs record a unique export only after ffprobe/file/hash validation, retries use new attempt IDs, and failed/cancelled/timed-out jobs have no export row.
- Temporary database migrations, API/media regression tests and workspace tests — PASS.

## Known limitations and remaining work

- Actual browser seeking was not exercised because browser access was unavailable in the verification environment. API range behavior is covered by an integration test, and the UI exposes native video controls.
- The default local database was not migrated during verification to protect existing user data. Startup applies migrations; upgrade behavior on a copy of an existing populated database remains unverified.
- Asset uploads use a bounded raw `application/octet-stream` request with kind/name/license/source query parameters rather than multipart form data. The UI handles this transport internally.
- Worker crash recovery was exercised by restoring a persisted active status into a fresh manager instance; abrupt OS process termination while FFmpeg is running was not tested. API restart during a live render and reconciliation of the same attempt were integration-tested.
- The API queue uses a 16-minute default timeout and the worker's existing 15-minute FFmpeg timeout. Actual timeout handling is tested by aging the temporary persisted start timestamp; a wall-clock 16-minute wait was not performed.
- Browser preview is a lightweight HTML/CSS approximation. Text wrapping and font rasterization can differ from FFmpeg; render parity has been checked against a short fixture, not exhaustive scripts, fonts or all effects. Browser media volume is capped at 1, so gains above 1 can sound quieter in preview than in the render.
- Playwright uses mocked API responses and does not exercise a full browser against the live API. API version conflict behavior and worker export are independently integration-tested. One audio track is supported by the renderer; the editor reports that constraint rather than pretending to add another track.
- Non-zero visual rotation and more than one audio track return explicit unsupported errors. Multiple simultaneous visual overlays are supported, but transitions between video tracks are not introduced by this phase.
- Text wrapping uses Pillow/FreeType metrics without RAQM on this host; shaping itself is performed by FFmpeg/HarfBuzz. Complex scripts are visually checked here, but exhaustive font/line-wrap QA across all user content is not available.
- FFmpeg must be installed locally with libx264, AAC, drawtext, FreeType and HarfBuzz. Setup detects missing font packages; the renderer rejects a build without HarfBuzz shaping.
- GitHub Actions was not run remotely. Local Windows commands above passed. The existing Starlette dependency stack emits one upstream deprecation warning.

## Next steps

- Stop at the Phase 05 boundary. Do not begin Phase 06 until requested.
