# ReelForge AI implementation status

Last updated: 2026-11-27
Current phase: 08 — AI and stock providers
Overall state: Phases 01–08 implemented and locally verified on Windows. Stop at the Phase 08 boundary. Phase 03's interactive browser seek, Phase 07's real Piper synthesis, and Phase 08's live external provider calls remain unverified; their local behavior is covered by tests.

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

## Phase 06 completed

- Added six original, version 1 cinematic templates: Midnight Rain, Ancient Wisdom, Dark Reality, Old Memories, Unspoken Love and Silent Diary. Templates use a generated solid-color background unless the user selects a locally imported image or video; no downloaded media is included.
- Added a versioned manifest v2 with a canonical JSON Schema and matching strict Pydantic validation. It adds a composition background color, vignette, pan/zoom, fade, and word/line reveal animations. V1 remains supported. Unknown effects, invalid effect amounts and v2-only features in v1 are rejected.
- Added persistent template catalog and brand profile records, with validated colors, optional local font asset, watermark text/visibility and incrementing brand profile versions. Template instantiation validates catalog version and selected assets, snapshots resolved branding into a new immutable version 1 project manifest, and preserves earlier manifests when a profile changes.
- Added brand font usage protection so a font asset cannot be deleted while a brand profile references it. Template project snapshots also record asset usage, protecting fonts and visual assets used by saved versions.
- Added template gallery, editable title/subtitle variables, generated/local visual selection, brand profile creation/version editing, live layout preview, and project creation/duplication flow. The editor now accepts v2 manifests and previews cinematic effects and grapheme-safe word/line reveal.
- Extended the FFmpeg renderer with explicit background color, vignette, animated pan/zoom, opening fade, and word/line reveal. Reveal segmentation and long-token wrapping use Unicode grapheme clusters; text is still shaped and rasterized through the existing FFmpeg/HarfBuzz path. Reveal is bounded to 24 words or lines with a clear error.
- Added real synthetic-media integration coverage: each of the six templates is instantiated with generated image media and an OFL font asset, rendered by the actual worker/FFmpeg into a validated preview MP4, then brand changes are checked against old and newly created snapshots. Added v2 schema/Pydantic rejection tests and a focused template gallery test.

## Phase 06 files created or changed

- API/catalog/brand: `apps/api/src/templates/`, `apps/api/src/app.module.ts`, `apps/api/src/projects/projects.module.ts`, `apps/api/src/projects/projects.service.ts`, `apps/api/src/assets/assets.service.ts`.
- Database: `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261128000000_templates_brand/migration.sql`.
- Frontend: `apps/web/src/ui/TemplateGallery.tsx`, `apps/web/src/ui/templates.css`, `apps/web/src/ui/App.tsx`, `apps/web/src/ui/VisualEditor.tsx`, `apps/web/src/ui/editor-model.ts`.
- Render contract and worker: `packages/render-schema/manifest-v2.schema.json`, `packages/render-schema/src/index.ts`, `services/media-engine/reelforge_worker/models.py`, `services/media-engine/reelforge_worker/renderer.py`, `services/media-engine/pyproject.toml`, `services/media-engine/uv.lock`.
- Tests: `apps/api/test/projects-assets.spec.ts`, `apps/web/src/ui/TemplateGallery.test.tsx`, `packages/render-schema/tests/manifest.test.ts`, `services/media-engine/tests/test_render.py`.

## Phase 06 acceptance criteria

- Six original named templates can be selected and instantiated as distinct projects — PASS; API integration created all six from generated media and OFL font fixtures.
- Every template produces a valid manifest and renders with fixture assets — PASS; all six produced real preview MP4s through the worker, and ffprobe validation succeeded.
- Brand profile changes affect newly instantiated projects and leave prior snapshots unchanged — PASS; integration test updated a profile to version 2 and compared old and new manifest values.
- Brand typography and watermark are persisted into new project snapshots — PASS; integration test used a local OFL font asset and watermark and verified saved manifest tracks.
- Cinematic effects and word/line reveal render; unsupported effects are rejected — PASS; actual v2 FFmpeg integration render exercised pan/zoom, vignette, fade and line reveal; JSON Schema and Pydantic tests reject unknown effects, missing amounts and v2 features in v1.
- Template preview and duplication/project creation — PASS; component test verifies variable preview and project creation request; API test covers template instantiation.
- Regression checks — PASS; see Phase 06 verification below. Existing editor E2E also passed.

Phase 06 Windows verification, 2026-11-27:

- `corepack pnpm install --frozen-lockfile` — passed with pnpm 10.26.0; lockfile is current. Corepack cache was set to `.cache/corepack` inside the workspace.
- `uv sync --locked --directory services/media-engine` — passed with the pinned `regex` dependency; uv cache was set to `.cache/uv` inside the workspace.
- `corepack pnpm build` — passed for shared-types, render-schema, API and web production bundle.
- `corepack pnpm typecheck` — passed across all TypeScript workspaces.
- `corepack pnpm lint` — passed across all TypeScript workspaces.
- `corepack pnpm test` — passed: API 8 tests across 3 suites, web 8 tests across 3 files, render-schema 5 tests (21 total). The API tests include six actual template renders.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/projects-assets.spec.ts` — passed: 2 integration tests, including six template project instantiations, generated PNG and OFL font imports, real worker renders, font snapshot assertions and brand version immutability.
- `uv run --directory services/media-engine pytest -q` — passed: 16 tests, including real v2 cinematic rendering with FFmpeg; one upstream Starlette/AnyIO `BlockingPortal` deprecation warning remains.
- `uv run --directory services/media-engine ruff check .` — passed.
- `corepack pnpm --filter @reelforge/render-schema test` — passed: 5 tests, including unknown effect and missing amount rejection.
- `corepack pnpm --filter @reelforge/web test:e2e` — passed: 1 Microsoft Edge editor workflow for edit, undo/redo, autosave, reopen, preview and queue regression.
- `corepack pnpm exec prettier --check <changed TypeScript, TSX, CSS, schema and status files>` — passed; `git diff --check` — passed (Git emitted only line-ending notices).
- Integration tests applied migrations only to fresh isolated temporary SQLite databases. The default `storage/database/reelforge.db` and user projects were not opened or migrated.

## Phase 07 completed

- Extended v2 audio tracks with loop, role (`music`, `narration`, `effect`) and music-ducking controls while preserving v1 manifests. The render queue now validates and accepts both manifest versions.
- Expanded the visual editor to add multiple simultaneous audio clips and edit source trim, timing, loop, role, gain, fades and music ducking. HTML preview mixes tracks, loops at the source duration, applies fades and lowers opted-in music during narration. Audio assets already receive a generated `showwavespic` proxy during safe import; the editor displays that waveform thumbnail in the media bin and timeline.
- Reworked worker audio assembly to trim or loop each clip, place clips at their frame offsets, apply gain/fades, mix multiple tracks, sidechain-compress ducked music under narration, and pass the final mix through an AAC-safe limiter. Output validation now requires silent renders to contain no audio, mixed renders to have AAC whose duration matches the composition within one frame, and measured decoded peak not to exceed 0 dBFS.
- Added optional offline Piper voice discovery and synthesis in the Python worker with authenticated loopback API proxy routes. Voice IDs resolve only to discovered local models under `storage/voices`; declared language capability and license metadata are exposed. Requests, model size, synthesis time and generated output size/duration are bounded. Generated WAV narration imports into the asset library with provider/license attribution. Piper remains optional and is never downloaded or required.
- Added script-to-caption generation using one editable text track per line, deterministic word-weighted frame timing, SRT serialization/download, and an SRT inclusion marker on caption tracks. Caption timing remains in the immutable render manifest and the same text tracks render into the MP4.
- Added worker integration tests for silent output, music-only output, looped multi-track mix, narration sidechain ducking, fade, clip peak and audio duration. Added Piper provider availability, voice language/license metadata, API proxy, multi-audio editor, caption timing and SRT tests.

## Phase 07 files created or changed

- Worker audio/TTS: `services/media-engine/reelforge_worker/audio_studio.py`, `services/media-engine/reelforge_worker/main.py`, `services/media-engine/reelforge_worker/models.py`, `services/media-engine/reelforge_worker/renderer.py`, `services/media-engine/tests/test_render.py`.
- Local voice storage setup: `scripts/setup.ps1` creates `storage/voices` for optional licensed Piper models.
- API TTS proxy and render validation: `apps/api/src/audio-studio/`, `apps/api/src/app.module.ts`, `apps/api/src/render-queue/render-queue.service.ts`, `apps/api/test/audio-studio.spec.ts`.
- Editor and schema: `apps/web/src/ui/VisualEditor.tsx`, `apps/web/src/ui/App.tsx`, `apps/web/src/ui/App.test.tsx`, `apps/web/src/ui/editor-model.ts`, `apps/web/src/ui/editor-model.test.ts`, `apps/web/src/ui/editor.css`, `packages/render-schema/manifest-v2.schema.json`, `packages/render-schema/tests/manifest.test.ts`.
- Documentation: `docs/STATUS.md`.

## Phase 07 acceptance criteria

- Silent reel renders without an audio stream — PASS; worker output validation rejects an unexpected stream and the real silent preview render asserts AAC is absent.
- Music-only reel renders and validates duration/peak — PASS; generated tone fixture renders to AAC, and ffprobe plus decoded peak measurement verify composition duration and non-clipping output.
- Mixed music and narration render; looping, fades and ducking work — PASS; generated 440 Hz music loops under a timed 1000 Hz narration fixture. The integration test confirms the music component falls during narration and the limited mix stays below 0 dBFS.
- Audio import waveform/proxy and timeline controls — PASS; safe import generates the existing FFmpeg `showwavespic` thumbnail, which the editor uses in the media bin and timeline. Editor component test covers multiple tracks, role, loop and duck controls.
- Local Piper voices expose language/license and unavailable voices produce a clear error — PASS for discovery metadata and provider-unavailable behavior. Piper is not installed on this host, so synthesis with a real installed Piper model is UNVERIFIED; voice generation is optional.
- Script captions have manifest timing and optional SRT export — PASS; tests verify generated caption tracks, weighted frame boundaries, SRT timestamps and editor download availability.

Phase 07 Windows verification, 2026-11-27:

- `corepack pnpm install --frozen-lockfile` — passed; lockfile is current. `uv sync --locked --directory services/media-engine` — passed. No additional dependency was required for Phase 07.
- `corepack pnpm build` — passed for all workspace packages, API and web production bundle.
- `corepack pnpm typecheck` — passed across all TypeScript workspaces.
- `corepack pnpm lint` — passed across all TypeScript workspaces.
- `corepack pnpm test` — passed: API 11 tests across 4 suites, web 11 tests across 3 files, render-schema 6 tests (28 total).
- `uv run --directory services/media-engine ruff check .` — passed.
- `uv run --directory services/media-engine pytest -q` — passed: 19 tests, including actual FFmpeg silent, music-only, mixed/ducked audio and MP4 validation. One upstream Starlette/AnyIO deprecation warning remains.
- `corepack pnpm --filter @reelforge/web test:e2e` — passed: 1 Microsoft Edge editor regression workflow.
- `scripts/setup.ps1` — PowerShell parser check passed after adding the optional voice-model storage directory; the setup script itself was not run because it applies migrations to the configured local database.
- `corepack pnpm exec prettier --check <changed source, test, schema and status files>` and `git diff --check` — passed; only Git line-ending notices were emitted.
- No new third-party dependency was required. The default local database and existing user projects were not opened or migrated.

## Phase 08 completed

- Added the persisted `ContentIdea` SQLite model and migration. Manual drafts include topic, language, hook, scenes with bounded durations, on-screen text, visual keywords, caption and hashtags. CRUD routes validate every field and keep drafts editable; the manual workflow needs no provider keys.
- Added a server-side content-provider contract with manual, local Ollama Chat API, and configurable OpenAI-compatible Chat Completions adapters. Only availability booleans reach the browser; API keys stay in the API environment and are not included in logs or responses. Ollama URLs must be loopback. The cloud endpoint must be HTTPS and is configured only from local environment settings.
- AI responses are capped at 256 KiB, requests time out after 30 seconds, retries are limited to two attempts, and output is parsed against a strict structured schema. Malformed JSON/schema output receives one correction attempt; provider 429 responses are returned as rate-limit errors without retrying.
- Added Pexels photo and video search using its documented API and server-held key. Search responses are normalized and cached in memory for 24 hours, misses are capped at 200 per hour, provider quota/reset headers are honored, and rate limits produce clear 429 errors.
- Pexels result IDs map to server-held media URLs; callers cannot submit arbitrary download URLs. API and media URLs are validated, media redirects are checked at every hop against the approved Pexels hosts, downloads have a two-minute timeout and 100 MiB limit, and results pass through the existing asset content probe/import pipeline. Imported source/license metadata records the photographer, Pexels page and Pexels License.
- Added the Ideas & stock screen with manual and generated draft editing, configured-provider selection, Pexels search, visible photographer/source links, and import to the existing media library. No social scraping or posting was introduced.

## Phase 08 files created or changed

- API/provider/persistence: `apps/api/src/discovery/`, `apps/api/src/app.module.ts`, `apps/api/src/assets/assets.module.ts`, `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261129000000_content_discovery/migration.sql`.
- UI: `apps/web/src/ui/DiscoveryStudio.tsx`, `apps/web/src/ui/DiscoveryStudio.test.tsx`, `apps/web/src/ui/discovery.css`, `apps/web/src/ui/App.tsx`.
- Tests: `apps/api/test/discovery.spec.ts`, `apps/api/test/projects-assets.spec.ts`.
- Configuration and usage docs: `.env.example`, `README.md`, `docs/STATUS.md`.

## Phase 08 acceptance criteria

- Offline manual workflow works with no credentials and drafts remain editable/persistent — PASS; API integration created, edited, listed and deleted an Odia draft in an isolated migrated SQLite database, and the UI test saved a manual draft without any configured provider.
- Manual, Ollama and configurable cloud provider paths exist; malformed structured output is validated and retries/timeouts are bounded — PASS for implementation and mocked provider behavior; malformed-output correction, cloud request construction, loopback Ollama restrictions and rate-limit handling have tests. Real Ollama/cloud generation is UNVERIFIED because no live provider credentials/model were supplied.
- Pexels search/import stores attribution and license metadata, caches responses, handles rate limits, and validates downloads and redirects — PASS for mocked behavior including successful import through the normal asset import interface, cache hit, 429, and unsafe redirect rejection. Live Pexels API behavior is UNVERIFIED because no API key was configured.
- Provider keys are never returned to the browser and no Instagram scraping is used — PASS by API response shape and implementation review; stock search is only through Pexels' documented API.
- Phase 08 regressions and affected workspaces — PASS; build, typecheck, lint, API/web/schema tests and isolated database migration/integration test passed (see verification below).

Phase 08 Windows verification, 2026-11-27:

- `corepack pnpm --filter @reelforge/api exec prisma generate --schema prisma/schema.prisma` — passed with Prisma 6.6.0.
- `corepack pnpm build` — passed for all TypeScript workspace packages, Nest API and Vite web production bundle.
- `corepack pnpm typecheck` — passed across all TypeScript workspaces.
- `corepack pnpm lint` — passed across all TypeScript workspaces.
- `corepack pnpm test` — passed: API 19 tests across 5 suites, web 12 tests across 4 files, render-schema 6 tests (37 total). Jest emitted an open-handle diagnostic after API tests; all suites passed and the command exited successfully.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/discovery.spec.ts` — passed: 7 tests covering provider retry/rate-limit behavior, loopback URL validation, Pexels cache and attribution (including deduplicated assets), unsafe redirect rejection, upstream 429, and URL token validation.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/projects-assets.spec.ts` — passed: 3 isolated SQLite/asset integration tests, including offline content draft CRUD and migration deployment.
- `corepack pnpm --filter @reelforge/web exec vitest run src/ui/DiscoveryStudio.test.tsx` — passed: 1 UI test creates and saves an offline manual draft.
- No new third-party dependency was required; no provider key was configured or used. The default local database and user projects were not opened or migrated.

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
- Phase 06 template preview remains a layout preview. Browser word/line reveal and pan/zoom approximate the worker; the worker's line reveal follows its measured font wrapping, and text reveal is limited to 24 words or lines per track.
- Phase 07 TTS provider discovery and unavailable errors were tested, but real Piper synthesis was not exercised because Piper and voice models are not installed. Install Piper and add licensed local models under `storage/voices` to enable it.
- Phase 08 Ollama, cloud Chat Completions and Pexels calls were tested with mocked HTTP responses only. No live credentials or local Ollama model were available. Pexels cache and request quota are in-memory per API process and reset on API restart; downloaded stock assets and their source/license attribution are persisted through the existing asset library.
- Playwright uses mocked API responses and does not exercise a full browser against the live API. API version conflict behavior and worker export are independently integration-tested. One audio track is supported by the renderer; the editor reports that constraint rather than pretending to add another track.
- Non-zero visual rotation returns an explicit unsupported error. Multiple simultaneous visual overlays are supported, but transitions between video tracks are not introduced by this phase.
- Text wrapping uses Pillow/FreeType metrics without RAQM on this host; shaping itself is performed by FFmpeg/HarfBuzz. Complex scripts are visually checked here, but exhaustive font/line-wrap QA across all user content is not available.
- FFmpeg must be installed locally with libx264, AAC, drawtext, FreeType and HarfBuzz. Setup detects missing font packages; the renderer rejects a build without HarfBuzz shaping.
- GitHub Actions was not run remotely. Local Windows commands above passed. The existing Starlette dependency stack emits one upstream deprecation warning.

## Next steps

- Stop at the Phase 08 boundary. Do not begin Phase 09 until requested.
- If desired, configure local Ollama, an OpenAI-compatible endpoint and/or `PEXELS_API_KEY` in the ignored local `.env` file, then perform live integration checks. No credentials were needed for the offline content workflow.
