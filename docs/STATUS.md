# ReelForge AI implementation status

Last updated: 2026-11-27
Current phase: 12 — Release and QA
Overall state: Phases 01–12 implemented and locally verified on Windows for local use. Stop at the Phase 12 boundary. Phase 03 interactive browser seeking, Phase 07 real Piper synthesis, Phase 08 live external provider calls, and Phase 09 live AI scene suggestions remain unverified; local paths and mocked provider behavior are covered by tests. Phase 11 measurements used five-second synthetic renders; real-world performance varies by machine. Desktop packaging/signing, remote CI, and a project source-license declaration remain release-publishing work.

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
- Phase 09 batch rows are persisted in SQLite, have stable content fingerprints and unique reel IDs per batch. Rendering is explicit after review and delegates to the existing one-slot queue; row IDs, plan data and export metadata retain reel/caption identity.
- Phase 10 calendar entries and nullable analytics are persisted in SQLite. Ready entries require a verified render export and a controlled local cover asset; published state and metrics are entered manually. Dashboard and CSV leave missing metrics unknown.
- Phase 11 selects a usable `h264_nvenc` encoder first, then `h264_qsv`, and falls back to `libx264`; each candidate must pass a real smoke encode using the production options. Render/filter threads are bounded. Video library previews use a checksum-keyed, capped proxy cache. Storage guards, structured operational logs, stale-file cleanup, a diagnostics view, and validated SQLite/media backup/restore are implemented locally.
- Phase 12 Windows launcher builds and serves the production web bundle on loopback, runs API and worker from configured local storage, checks health, and validates service process start times before stopping. Setup uses pinned dependencies, supports isolated configuration/storage paths, generates fonts under the configured root, and does not truncate an existing database.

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

- Six original named templates can be selected and instantiated as distinct projects â€” PASS; API integration created all six from generated media and OFL font fixtures.
- Every template produces a valid manifest and renders with fixture assets â€” PASS; all six produced real preview MP4s through the worker, and ffprobe validation succeeded.
- Brand profile changes affect newly instantiated projects and leave prior snapshots unchanged â€” PASS; integration test updated a profile to version 2 and compared old and new manifest values.
- Brand typography and watermark are persisted into new project snapshots â€” PASS; integration test used a local OFL font asset and watermark and verified saved manifest tracks.
- Cinematic effects and word/line reveal render; unsupported effects are rejected â€” PASS; actual v2 FFmpeg integration render exercised pan/zoom, vignette, fade and line reveal; JSON Schema and Pydantic tests reject unknown effects, missing amounts and v2 features in v1.
- Template preview and duplication/project creation â€” PASS; component test verifies variable preview and project creation request; API test covers template instantiation.
- Regression checks â€” PASS; see Phase 06 verification below. Existing editor E2E also passed.

Phase 06 Windows verification, 2026-11-27:

- `corepack pnpm install --frozen-lockfile` â€” passed with pnpm 10.26.0; lockfile is current. Corepack cache was set to `.cache/corepack` inside the workspace.
- `uv sync --locked --directory services/media-engine` â€” passed with the pinned `regex` dependency; uv cache was set to `.cache/uv` inside the workspace.
- `corepack pnpm build` â€” passed for shared-types, render-schema, API and web production bundle.
- `corepack pnpm typecheck` â€” passed across all TypeScript workspaces.
- `corepack pnpm lint` â€” passed across all TypeScript workspaces.
- `corepack pnpm test` â€” passed: API 8 tests across 3 suites, web 8 tests across 3 files, render-schema 5 tests (21 total). The API tests include six actual template renders.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/projects-assets.spec.ts` â€” passed: 2 integration tests, including six template project instantiations, generated PNG and OFL font imports, real worker renders, font snapshot assertions and brand version immutability.
- `uv run --directory services/media-engine pytest -q` â€” passed: 16 tests, including real v2 cinematic rendering with FFmpeg; one upstream Starlette/AnyIO `BlockingPortal` deprecation warning remains.
- `uv run --directory services/media-engine ruff check .` â€” passed.
- `corepack pnpm --filter @reelforge/render-schema test` â€” passed: 5 tests, including unknown effect and missing amount rejection.
- `corepack pnpm --filter @reelforge/web test:e2e` â€” passed: 1 Microsoft Edge editor workflow for edit, undo/redo, autosave, reopen, preview and queue regression.
- `corepack pnpm exec prettier --check <changed TypeScript, TSX, CSS, schema and status files>` â€” passed; `git diff --check` â€” passed (Git emitted only line-ending notices).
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

- Silent reel renders without an audio stream â€” PASS; worker output validation rejects an unexpected stream and the real silent preview render asserts AAC is absent.
- Music-only reel renders and validates duration/peak â€” PASS; generated tone fixture renders to AAC, and ffprobe plus decoded peak measurement verify composition duration and non-clipping output.
- Mixed music and narration render; looping, fades and ducking work â€” PASS; generated 440 Hz music loops under a timed 1000 Hz narration fixture. The integration test confirms the music component falls during narration and the limited mix stays below 0 dBFS.
- Audio import waveform/proxy and timeline controls â€” PASS; safe import generates the existing FFmpeg `showwavespic` thumbnail, which the editor uses in the media bin and timeline. Editor component test covers multiple tracks, role, loop and duck controls.
- Local Piper voices expose language/license and unavailable voices produce a clear error â€” PASS for discovery metadata and provider-unavailable behavior. Piper is not installed on this host, so synthesis with a real installed Piper model is UNVERIFIED; voice generation is optional.
- Script captions have manifest timing and optional SRT export â€” PASS; tests verify generated caption tracks, weighted frame boundaries, SRT timestamps and editor download availability.

Phase 07 Windows verification, 2026-11-27:

- `corepack pnpm install --frozen-lockfile` â€” passed; lockfile is current. `uv sync --locked --directory services/media-engine` â€” passed. No additional dependency was required for Phase 07.
- `corepack pnpm build` â€” passed for all workspace packages, API and web production bundle.
- `corepack pnpm typecheck` â€” passed across all TypeScript workspaces.
- `corepack pnpm lint` â€” passed across all TypeScript workspaces.
- `corepack pnpm test` â€” passed: API 11 tests across 4 suites, web 11 tests across 3 files, render-schema 6 tests (28 total).
- `uv run --directory services/media-engine ruff check .` â€” passed.
- `uv run --directory services/media-engine pytest -q` â€” passed: 19 tests, including actual FFmpeg silent, music-only, mixed/ducked audio and MP4 validation. One upstream Starlette/AnyIO deprecation warning remains.
- `corepack pnpm --filter @reelforge/web test:e2e` â€” passed: 1 Microsoft Edge editor regression workflow.
- `scripts/setup.ps1` â€” PowerShell parser check passed after adding the optional voice-model storage directory; the setup script itself was not run because it applies migrations to the configured local database.
- `corepack pnpm exec prettier --check <changed source, test, schema and status files>` and `git diff --check` â€” passed; only Git line-ending notices were emitted.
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

- Offline manual workflow works with no credentials and drafts remain editable/persistent â€” PASS; API integration created, edited, listed and deleted an Odia draft in an isolated migrated SQLite database, and the UI test saved a manual draft without any configured provider.
- Manual, Ollama and configurable cloud provider paths exist; malformed structured output is validated and retries/timeouts are bounded â€” PASS for implementation and mocked provider behavior; malformed-output correction, cloud request construction, loopback Ollama restrictions and rate-limit handling have tests. Real Ollama/cloud generation is UNVERIFIED because no live provider credentials/model were supplied.
- Pexels search/import stores attribution and license metadata, caches responses, handles rate limits, and validates downloads and redirects â€” PASS for mocked behavior including successful import through the normal asset import interface, cache hit, 429, and unsafe redirect rejection. Live Pexels API behavior is UNVERIFIED because no API key was configured.
- Provider keys are never returned to the browser and no Instagram scraping is used â€” PASS by API response shape and implementation review; stock search is only through Pexels' documented API.
- Phase 08 regressions and affected workspaces â€” PASS; build, typecheck, lint, API/web/schema tests and isolated database migration/integration test passed (see verification below).

Phase 08 Windows verification, 2026-11-27:

- `corepack pnpm --filter @reelforge/api exec prisma generate --schema prisma/schema.prisma` â€” passed with Prisma 6.6.0.
- `corepack pnpm build` â€” passed for all TypeScript workspace packages, Nest API and Vite web production bundle.
- `corepack pnpm typecheck` â€” passed across all TypeScript workspaces.
- `corepack pnpm lint` â€” passed across all TypeScript workspaces.
- `corepack pnpm test` â€” passed: API 19 tests across 5 suites, web 12 tests across 4 files, render-schema 6 tests (37 total). Jest emitted an open-handle diagnostic after API tests; all suites passed and the command exited successfully.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/discovery.spec.ts` â€” passed: 7 tests covering provider retry/rate-limit behavior, loopback URL validation, Pexels cache and attribution (including deduplicated assets), unsafe redirect rejection, upstream 429, and URL token validation.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/projects-assets.spec.ts` â€” passed: 3 isolated SQLite/asset integration tests, including offline content draft CRUD and migration deployment.
- `corepack pnpm --filter @reelforge/web exec vitest run src/ui/DiscoveryStudio.test.tsx` â€” passed: 1 UI test creates and saves an offline manual draft.
- No new third-party dependency was required; no provider key was configured or used. The default local database and user projects were not opened or migrated.

## Phase 09 completed

- Added CSV and JSON import/preview, capped at 100 rows and 1 MiB source content. CSV supports quoted cells and scene columns through twelve scenes; JSON accepts an array or an `items` array. Row validation reports field-level issues, unknown columns, duplicate reel IDs/content, invalid template slugs, missing local assets and assets with an incompatible kind. Preview is non-persistent; saved drafts are editable.
- Added a deterministic content director that chooses a template by topic keywords, distributes requested scene durations to the target runtime, creates frame-accurate scene cue plans, and records readable decision notes. Local image/video asset IDs can be assigned to scene visuals; imported font asset IDs can be assigned for captions.
- Added persisted `ReelBatch`/`BatchItem` records, content fingerprint uniqueness across queued work, explicit selected-row queueing through `RenderQueueService`, per-row enqueue errors, one-at-a-time jobs, batch cancellation, and retry of failed jobs. Stale interrupted `PLANNING` rows are recovered as actionable failures after API startup.
- Added optional scene suggestions through the existing Ollama/OpenAI-compatible provider service. Suggestions are validated and returned as reviewable input; they do not queue a render or change the saved draft until the user saves the row.
- Added the Batch studio route with file/text import, preview, draft list, row editing and validation, explicit selection/queue action, progress, cancel/retry, and per-reel MP4 and SRT download links. Captions are generated from the saved scene timing plan and named `reel-<reelId>-captions.srt`.
- Set the production API JSON parser limit to 2 MiB so the documented 1 MiB content ceiling is usable despite JSON request overhead. No new third-party dependency was required.

## Phase 09 files created or changed

- API: `apps/api/src/batches/`, `apps/api/src/app.module.ts`, `apps/api/src/discovery/discovery.module.ts`, `apps/api/src/main.ts`.
- Database: `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261130000000_batch_director/migration.sql`.
- UI: `apps/web/src/ui/BatchDirector.tsx`, `apps/web/src/ui/BatchDirector.test.tsx`, `apps/web/src/ui/batch.css`, `apps/web/src/ui/App.tsx`.
- Tests: `apps/api/test/render-queue.spec.ts` (real worker integration for mixed rows, sequential renders, cancellation, retry and reel-specific SRT files).
- Usage and status: `README.md`, `docs/STATUS.md`.

## Phase 09 acceptance criteria

- Import mixed valid and invalid CSV rows and show actionable field errors before rendering â€” PASS; API preview checks a two-valid/one-invalid source and verifies the missing-hook field error. The UI preview reports valid/invalid counts and row-level errors.
- Valid selected reels render sequentially, with review required first â€” PASS; integration test saves a draft, confirms no jobs exist for its rows, explicitly enqueues the two valid rows and verifies they complete in queue order. UI test confirms preview/save alone never calls enqueue and the queue button does.
- Rule-based template and scene timing are deterministic and included in the review plan â€” PASS; integration assertion verifies the selected template and exact 150-frame, 5-second scene plan.
- Duplicate content is prevented and row-level enqueue errors are retained â€” PASS; equivalent already-queued content previews invalid with an actionable duplicate message; invalid rows remain visible when valid rows are queued.
- Cancel and retry batch work â€” PASS; integration test cancels an actually queued batch job while the scheduler is held, then retries a worker-failed row and confirms a new attempt ID.
- Reel export metadata and captions preserve the reel ID â€” PASS; actual worker exports carry matching reel IDs, and downloaded SRT content and `Content-Disposition` filename are checked against each row ID.
- No mandatory provider/credential for rule-based/offline batch workflow â€” PASS. Live AI suggestions are UNVERIFIED without a configured provider; mocked provider integration remains covered by Phase 08 tests.

Phase 09 Windows verification, 2026-11-27:

- `corepack pnpm --filter @reelforge/api exec prisma generate --schema prisma/schema.prisma` â€” passed.
- `corepack pnpm --filter @reelforge/api typecheck` and `corepack pnpm --filter @reelforge/api build` â€” passed.
- `corepack pnpm --filter @reelforge/web typecheck` â€” passed.
- `corepack pnpm --filter @reelforge/api lint` and `corepack pnpm --filter @reelforge/web lint` â€” passed.
- `corepack pnpm --filter @reelforge/web test` â€” passed: 14 tests across five files, including the explicit-review-before-enqueue behavior and the Batch studio navigation route.
- `corepack pnpm --filter @reelforge/api test -- --runTestsByPath test/render-queue.spec.ts` â€” passed: six tests, including Phase 09 CSV preview, actual FFmpeg renders for two selected rows, caption download, duplicate detection, queued batch cancellation and retry with a distinct worker attempt ID. Isolated Prisma migrations ran in a temporary SQLite database; a pnpm symlink fixture issue and two test URL/synchronization issues found on the first run were corrected and the clean rerun passed.
- API Jest prints its existing open-handle diagnostic after the suites pass. The targeted command exited successfully; workspace-wide verification is recorded below.
- Final workspace regression commands `corepack pnpm build`, `corepack pnpm typecheck`, `corepack pnpm lint`, and `corepack pnpm test` â€” all passed. Full test totals: API 21 across five suites, web 14 across five files, render-schema 6 (41 total). The API integration suite deployed all migrations into its isolated test databases and rendered actual FFmpeg outputs.
- No additional dependency was needed. Temporary test database, assets, font bundle, worker jobs and MP4 exports stayed under the isolated `storage/temp/phase04-*` fixture root, which the test cleaned. Existing user storage/database were not opened or migrated.

## Phase 10 completed

- Added persisted `CalendarEntry` and `AnalyticsRecord` models and the Phase 10 SQLite migration. Calendar entries are scheduled to a date/time, target Instagram, TikTok or YouTube Shorts, and hold independent caption/hashtag content per platform. Entries may link to a verified completed render and an imported local cover image; foreign keys protect both from deletion while referenced.
- Added a weekly planner screen with week navigation, per-day posts, draft/ready/published status, platform caption and hashtag editing, completed render/cover selection, manual published URL, and actual metric entry. Calendar date queries carry the browser's UTC offset and entries are grouped by local date; an API regression check covers a post just after India-local midnight whose UTC timestamp is on the prior date. There is no automatic posting path.
- `READY` requires a completed MP4 export and PNG/JPEG/WebP cover. `PUBLISHED` requires a manually entered HTTP(S) URL and records a publication timestamp. Published history cannot be deleted or downgraded to draft.
- Added analytics for reach, watch time, saves, shares and followers gained. Every metric is nullable; sums report known-entry coverage, missing values are never replaced with zero, and follower conversion is only computed over posts with both reach and follower values. Invalid or out-of-range dates are rejected.
- Added weekly CSV export with entry, platform, schedule, linked render/cover, captions, hashtags, published URL and metrics. CSV cells are escaped and formula-leading user text is neutralized.
- Added streaming ZIP publishing bundles for ready/published entries. Each bundle contains the verified render MP4, platform caption with hashtags, the selected local cover, and `post.json` metadata; file paths come from the existing controlled asset and render services. Bundle generation uses pinned `archiver` and does not call social APIs.
- Added asset-use protection for cover images referenced by calendar entries. No real social account or credential is needed.

## Phase 10 files created or changed

- API: `apps/api/src/planner/`, `apps/api/src/app.module.ts`, `apps/api/src/assets/assets.service.ts`.
- Persistence: `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261201000000_content_planner/migration.sql`.
- Web: `apps/web/src/ui/PlannerStudio.tsx`, `apps/web/src/ui/planner.css`, `apps/web/src/ui/App.tsx`, `apps/web/src/ui/App.test.tsx`.
- Integration tests: `apps/api/test/render-queue.spec.ts` includes real worker output, generated cover, API calendar/metrics/CSV and ZIP verification.
- Dependencies and usage docs: `apps/api/package.json`, `pnpm-lock.yaml`, `README.md`, `docs/STATUS.md`.

## Phase 10 acceptance criteria

- Plan posts for a week and link them to completed exports â€” PASS; API integration creates two independently captioned platform entries on different week days, linked to an actual completed worker export.
- Draft, ready and published manual workflow â€” PASS; draft creation, ready validation, manual published URL/timestamp and exported job association are tested. A ready transition without a cover receives an actionable 400 response.
- Enter metrics and verify dashboard calculations â€” PASS; integration checks reach, saves and follower conversion math over two posts. Missing reach/follower/watch-time/shares remain null, and the dashboard reports coverage instead of treating unknowns as zero.
- CSV export â€” PASS; integration checks the downloaded week CSV includes both platforms, caption and reported metric values while unknown metric cells remain empty.
- Publishing bundle â€” PASS; an actual downloaded ZIP was inspected with Python `zipfile` and contains the rendered MP4 with an MP4 signature, the caption+hashtags, generated PNG cover and metadata linking the correct render/checksum/platform.
- No automatic publishing â€” PASS; only manual publication URL/status fields exist; no social posting endpoint or provider was added.

Phase 10 verification, 2026-11-27:

- Installed pinned API dependency `archiver@7.0.1` and type package `@types/archiver@7.0.0`; pnpm updated the lockfile. No credentials or paid service were needed.
- `corepack pnpm --filter @reelforge/api exec prisma format --schema prisma/schema.prisma` and `corepack pnpm --filter @reelforge/api exec prisma generate --schema prisma/schema.prisma` â€” passed.
- API/web typechecks and all 15 web tests passed, including the planner navigation and manual draft UI test.
- `corepack pnpm --filter @reelforge/api test -- --runTestsByPath test/render-queue.spec.ts` â€” passed: seven tests; Phase 10 case deployed the migration to a fresh SQLite database, rendered a real reel with the local worker, generated/imported a synthetic PNG cover, and verified state changes, analytics calculations, CSV data, asset retention and ZIP file contents. Jest emitted its existing open-handle diagnostic after passing.
- `corepack pnpm install --frozen-lockfile` â€” passed; the archiver package and type dependency are pinned in the lockfile.
- Final workspace regression: `corepack pnpm build`, `corepack pnpm typecheck`, `corepack pnpm lint`, and `corepack pnpm test` â€” all passed. Test totals: API 22 across five suites, web 15 across five files, render-schema 6 (43 total). `corepack pnpm exec prettier --check` passed for changed TypeScript, TSX, CSS, JSON, Markdown and package files; `prisma format` passed for the Prisma schema; `git diff --check` passed with only configured LF/CRLF notices.
- Final recheck after adding local-time calendar range handling: API `jest --runInBand` passed all 22 tests in five suites, web `vitest run` passed all 15 tests in five files, and render-schema `vitest run` passed all 6 tests. The planner integration was rerun after adding the local-midnight UTC-boundary assertion and passed, including a newly generated real MP4 and inspected publishing ZIP. API and web TypeScript checks and production builds passed; render-schema TypeScript check passed; ESLint passed for API, web and render-schema sources; Prettier passed for adjusted source and test files; `git diff --check` passed. Corepack could not create its package-manager cache under the restricted user-profile directory in this verification session, so final checks used the installed workspace-local executables; the frozen-lockfile install had already passed before this source-only timezone adjustment.
- Test database, generated media, exports and bundles remained under a temporary isolated `storage/temp/phase04-*` test root, which the integration suite removes. The default user database and assets were not opened or migrated.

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

- `corepack pnpm install --frozen-lockfile` â€” passed with pnpm 10.26.0.
- `uv sync --locked --directory services/media-engine` â€” passed; worker package installed and CLI entry point available.
- `uv run --directory services/media-engine ruff check .` â€” passed.
- `uv run --directory services/media-engine pytest -q` â€” passed: 13 tests, including actual 15-second preview and final renders, AAC audio output, CLI stdin render, authenticated HTTP render/progress, active FFmpeg cancellation, request-size/JSON validation, traversal rejection, invalid manifest and missing-asset errors. One Starlette `BlockingPortal` deprecation warning remains.
- `corepack pnpm build` â€” passed for API, web, shared-types and render-schema.
- `corepack pnpm typecheck` â€” passed across all TypeScript workspaces.
- `corepack pnpm lint` â€” passed across all TypeScript workspaces.
- `corepack pnpm test` â€” passed: API 2, web 1, render-schema 2 (5 total).
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1` â€” passed; frozen installs, SQLite migration and OFL font bundle generation completed.
- `scripts/start.ps1` / `scripts/stop.ps1` â€” passed; all three services were healthy on loopback, and the worker reported both `rendererReady=true` and `textShapingReady=true`.
- HarfBuzz verification â€” installed FFmpeg reports `drawtext.text_shaping` and `--enable-libharfbuzz`; Pillow 13.0.0 on this Windows host reports RAQM unavailable, and the selected FFmpeg shaping path is used.
- Persistent CLI acceptance renders and ffprobe metadata:
  - Preview: H.264, yuv420p, 360x640, 30 fps, 450 frames, 15.0 seconds.
  - Final: H.264, yuv420p, 1080x1920, 30 fps, 450 frames, 15.0 seconds.
- Manually inspected `storage/temp/phase02-preview-frame.png`; Hindi and Odia text are visible and shaped, with no tofu glyph in the inspected frame.

Phase 03 Windows verification, 2026-11-26:

- `corepack pnpm install --frozen-lockfile` â€” passed with pnpm 10.26.0; lockfile is current.
- `corepack pnpm build` â€” passed for shared-types, render-schema, API and web production bundle.
- `corepack pnpm typecheck` â€” passed across all TypeScript workspaces.
- `corepack pnpm lint` â€” passed across all TypeScript workspaces after removing one unused import found by the first lint run.
- `corepack pnpm test` â€” passed: API 3 tests across 2 suites, web 2 tests, render-schema 2 tests (7 total).
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/projects-assets.spec.ts` â€” passed: 1 integration suite against a fresh isolated SQLite DB; generated video/image/audio/font fixtures and exercised API restart, media range delivery and project persistence.
- `uv run --directory services/media-engine pytest` â€” passed: 13 tests (including Phase 02 rendering and worker tests).
- `uv run --directory services/media-engine ruff check .` â€” passed.
- `corepack pnpm exec prettier --check <Phase 03 source, test and documentation files>` â€” passed; all matched files use Prettier style.
- Prisma `migrate deploy` completed in the isolated integration database with both foundation and Phase 03 migrations. The existing ignored user database was intentionally not modified.
- The Phase 03 integration test received a successful `206 Partial Content` response for the synthetic MP4 and validated its byte count. UI tests confirm the video uses native controls and the API-backed media URL. An end-to-end seek interaction in an actual browser could not be verified: the computer-use environment reported â€œThe browser access host is unavailable.â€

Phase 04 Windows verification, 2026-11-26:

- `corepack pnpm install --frozen-lockfile` â€” passed with pnpm 10.26.0 after adding pinned Socket.IO server/client dependencies.
- `corepack pnpm build` â€” passed for all TypeScript workspaces; API Nest build and Vite production bundle completed.
- `corepack pnpm typecheck` â€” passed across the TypeScript workspaces.
- `corepack pnpm lint` â€” passed across the TypeScript workspaces.
- `corepack pnpm test` â€” passed: API 6 tests across 3 suites; web 3 tests; render-schema 2 tests (11 total). The API render-queue suite starts a separate real FastAPI worker and FFmpeg renders.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand --detectOpenHandles test/render-queue.spec.ts` â€” passed: 3 integration tests, including actual Socket.IO progress/status delivery, sequential FFmpeg jobs, API restart, cancellation, retry, timeout and verified MP4 export/download.
- `corepack pnpm --filter @reelforge/api exec jest --runInBand test/projects-assets.spec.ts` â€” passed: project/media integration verifies that queued jobs retain referenced assets until cancellation.
- `uv run --directory services/media-engine pytest -q` â€” passed: 14 tests, including worker attempt idempotency and recovery of an interrupted atomic status record after manager restart. One upstream Starlette/AnyIO deprecation warning remains.
- `uv run --directory services/media-engine ruff check .` â€” passed.
- `corepack pnpm exec prettier --write ...` â€” applied to Phase 04 TypeScript, TSX and CSS files; a follow-up formatting check is recorded below.
- Phase 04 test migrations were applied to fresh temporary SQLite databases. Existing `storage/database/reelforge.db` was not used or changed.
- Final Phase 04 rerun after reconciling this status document: `corepack pnpm build`, `corepack pnpm typecheck`, `corepack pnpm lint`, and `corepack pnpm test` all passed; the test command reported API 6, web 3, and render-schema 2 tests (11 total). `uv run --directory services/media-engine pytest -q` passed 14 tests and `uv run --directory services/media-engine ruff check .` passed. The Python run reported one upstream Starlette/AnyIO deprecation warning. Prettier check passed for changed TypeScript, TSX, CSS, README and status files. Corepack and uv caches were directed to workspace-local directories because the default user-profile cache paths are outside this environment's writable boundary.

Phase 05 Windows verification, 2026-11-26:

- `corepack pnpm test` â€” passed: API 7 tests across 3 suites (including real FFmpeg render-queue integration), web 7 tests, render-schema 2 tests (16 total).
- `corepack pnpm --filter @reelforge/web test:e2e` â€” passed: 1 Microsoft Edge workflow; dragged a timeline trim handle, edited text, exercised undo/redo/split/playback, waited for autosave, reopened the saved version and queued final export.
- `corepack pnpm build` â€” passed for all TypeScript workspaces; Nest API build and Vite production bundle completed.
- `corepack pnpm typecheck` â€” passed across all TypeScript workspaces.
- `corepack pnpm lint` â€” passed across all TypeScript workspaces.
- `uv run --directory services/media-engine pytest -q` â€” passed: 14 tests, including worker rendering; one upstream Starlette/AnyIO `BlockingPortal` deprecation warning remains.
- `uv run --directory services/media-engine ruff check .` â€” passed.
- `corepack pnpm install --frozen-lockfile` â€” passed; lockfile is current with pinned Playwright dependency.
- `corepack pnpm exec prettier --check <Phase 05 source, tests, configuration and docs>` â€” passed; `git diff --check` passed (Git emitted only its configured LF-to-CRLF notices).
- The render-queue suite generated and rendered a real synthetic fixture through FFmpeg and inspected extracted MP4 frames. The short red text fixture was absent before and after its configured interval and appeared inside its expected position bounds during that interval.
- The browser E2E uses mocked HTTP/socket API responses for deterministic UI workflow. API compare-and-swap and actual worker/render integration are covered by separate API integration tests. Test state is isolated; the default local DB and user assets were not modified.

## Phase 05 acceptance criteria

- Create/edit a reel using media and text controls, autosave it and reopen the saved version â€” PASS in the Edge workflow and component workflow; API persists immutable versions with optimistic conflict detection.
- Undo and redo timeline edits â€” PASS in editor model/component tests and Edge workflow.
- Preview playback and queue an export from the saved version â€” PASS in Edge workflow; queue/export backend remains covered by real API/worker tests.
- Compare editor placement and timing to an actual render â€” PASS for the generated text fixture: the browser helper mirrors worker safe-area placement rules; FFmpeg output frame checks verify its configured time interval and position.
- Main Playwright workflow â€” PASS in installed Microsoft Edge, 1 test.
- Workspace regression verification â€” PASS: build, typecheck, lint, 16 TypeScript tests, 14 Python tests and Ruff; see Phase 05 Windows verification.

## Phase 02 acceptance criteria

- Worker CLI and authenticated render/status/cancel endpoints â€” PASS; CLI and HTTP path each completed a real render.
- FFmpeg/ffprobe argument-array execution, progress parsing, bounded timeout, cleanup and atomic output validation/rename â€” PASS; render, progress and output checks are exercised.
- Real 15-second 1080x1920 final render â€” PASS; ffprobe confirmed H.264/yuv420p, exact dimensions, 30 fps, 450 frames and 15 seconds.
- Real 15-second 360x640 preview render â€” PASS; ffprobe confirmed H.264/yuv420p, exact dimensions, 30 fps, 450 frames and 15 seconds.
- Hindi/Odia shaping and visual inspection â€” PASS on current FFmpeg build with HarfBuzz; inspected saved preview frame.
- Invalid manifest and missing asset clear errors â€” PASS; invalid manifest is rejected as 422 and renderer reports `ASSET_INVALID` with missing asset ID.

## Phase 03 acceptance criteria

- Import synthetic media and persist metadata â€” PASS for generated video, image, audio and font fixtures, including probes, SHA-256 deduplication, thumbnail generation and license metadata.
- Reopen a project after an API restart â€” PASS against the temporary migrated SQLite database.
- Seek video in a browser â€” UNVERIFIED. The media endpoint returned valid byte-range responses and UI tests cover native video controls; browser access was unavailable, and the fallback Chrome UI session timed out awaiting computer-use approval.
- Reject traversal and invalid uploads â€” PASS for unsafe names, corrupt video and invalid font content.
- Prevent deletion of referenced assets â€” PASS; deletion is rejected while a project version references the asset and succeeds after the project is removed.
- Phase integration tests â€” PASS, including fresh temporary database migrations and cleanup.

## Phase 04 acceptance criteria

- Two jobs execute sequentially â€” PASS; the live worker integration rendered and verified two separate preview MP4s in order.
- Progress survives reconnect â€” PASS; API was closed while a real render remained active, then reopened and reconciled the same attempt from SQLite and worker status.
- Socket.IO progress/status events and polling fallback â€” PASS; the integration test received real `render.progress`/`render.status` events; the UI test verifies query-driven queue refresh and real status/download rendering.
- Cancel queued and active jobs â€” PASS; queued cancellation released its asset references, and active cancellation stopped the worker without creating an export.
- Simulate worker failure and restart â€” PASS at the persisted-status recovery boundary; a second `JobManager` process instance converts a saved active attempt to `WORKER_RESTARTED` and returns that same failure for an idempotent request. A forced OS-level worker kill during FFmpeg was not run.
- Explicit retry â€” PASS; a worker-rejected render was retried as a new attempt ID, and remained failed without recording an export.
- No duplicate exports or false completed states â€” PASS; successful jobs record a unique export only after ffprobe/file/hash validation, retries use new attempt IDs, and failed/cancelled/timed-out jobs have no export row.
- Temporary database migrations, API/media regression tests and workspace tests â€” PASS.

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
- Phase 09's deterministic import/director/queue/export path was exercised end to end with a live local worker. AI scene suggestions use the Phase 08 provider layer, whose HTTP/provider behavior is mocked in tests; a live local Ollama model or cloud provider was unavailable and has not been exercised.
- Phase 10 does not connect to social accounts or verify manually entered published URLs against remote sites. Publishing and metric entry are deliberately local/manual, and no social posting is part of this phase's scope.
- Playwright uses mocked API responses and does not exercise a full browser against the live API. API version conflict behavior and worker export are independently integration-tested. One audio track is supported by the renderer; the editor reports that constraint rather than pretending to add another track.
- Non-zero visual rotation returns an explicit unsupported error. Multiple simultaneous visual overlays are supported, but transitions between video tracks are not introduced by this phase.
- Text wrapping uses Pillow/FreeType metrics without RAQM on this host; shaping itself is performed by FFmpeg/HarfBuzz. Complex scripts are visually checked here, but exhaustive font/line-wrap QA across all user content is not available.
- FFmpeg must be installed locally with libx264, AAC, drawtext, FreeType and HarfBuzz. Setup detects missing font packages; the renderer rejects a build without HarfBuzz shaping.
- GitHub Actions was not run remotely. Local Windows commands above passed. The existing Starlette dependency stack emits one upstream deprecation warning.

## Next steps

- Stop at the Phase 12 boundary. Do not begin another phase until requested.
- Phase 09 AI scene suggestions remain optional; configure Ollama or an OpenAI-compatible provider in the ignored local `.env` if live AI generation is desired. The Phase 10 planner, analytics and exports need no provider credentials.

## Phase 11 completed

- Added renderer reliability diagnostics that list FFmpeg's H.264 encoders and run a real two-frame smoke encode for each. The renderer prefers `h264_qsv` only when that smoke test works and otherwise uses `libx264`, reporting the fallback reason. Filter and encoder thread counts are capped at two; FFmpeg remains launched with argument arrays, timeout, cancellation and atomic output validation.
- Added bounded render memory sampling, per-render encode/validation timing and output-size metrics. Added a reproducible synthetic benchmark that runs actual preview and 1080p renders, reports observed wall time, selected encoder, peak encoder working set, output size and storage readings, then removes its generated outputs.
- Added SHA-256-addressed 360x640 video preview proxies. Proxy generation is bounded and best-effort; the original remains usable on proxy failure. The cache is limited to 500 files / 2 GiB and cleanup removes old unreferenced cache files. Upload, proxy and render paths check available storage and return clear errors when the reserved free space is insufficient or ENOSPC occurs.
- Added safe startup and on-demand removal of stale UUID render work directories, partial exports, old uploads and orphaned proxy/maintenance files. Cleanup is run with the queue paused and only touches controlled storage roots.
- Added JSON operational logging for API and worker events without including credentials or filesystem paths, plus an authenticated diagnostics route and a Diagnostics UI for storage, database, queue, worker/encoder status and cache usage.
- Added portable `.tar.gz` database/media backups. SQLite uses `VACUUM INTO` for a consistent snapshot. Restore streams to a bounded staging area, rejects traversal, links, unexpected archive members, invalid SQLite databases and incompatible/missing migrations; it pauses queue writes, refuses active render jobs, swaps the local database/media state and rolls back on restore errors. The UI requires explicit typed confirmation.
- Added isolated recovery, cleanup, encoder fallback, unavailable FFmpeg, low-disk, corrupt-media, proxy byte-range and worker lifecycle checks. Existing local-first behavior and the one-render queue remain intact.

## Phase 11 files created or changed

- Worker reliability/benchmark: `services/media-engine/reelforge_worker/reliability.py`, `services/media-engine/reelforge_worker/renderer.py`, `services/media-engine/reelforge_worker/jobs.py`, `services/media-engine/reelforge_worker/main.py`, `services/media-engine/scripts/benchmark_render.py`.
- API storage, proxy and recovery: `apps/api/src/assets/assets.service.ts`, `apps/api/src/assets/assets.controller.ts`, `apps/api/src/maintenance/`, `apps/api/src/structured-logger.ts`, `apps/api/src/main.ts`, `apps/api/src/render-queue/render-queue.service.ts`, `apps/api/src/app.module.ts`, `apps/api/src/database.module.ts`.
- Frontend and tests: `apps/web/src/ui/DiagnosticsStudio.tsx`, `apps/web/src/ui/diagnostics.css`, `apps/web/src/ui/App.tsx`, `apps/web/src/ui/App.test.tsx`, `apps/api/test/projects-assets.spec.ts`, `apps/api/test/render-queue.spec.ts`, `services/media-engine/tests/test_render.py`.
- User and status documentation: `README.md`, `docs/STATUS.md`.

## Phase 11 acceptance criteria

- Preview and 1080p rendering measured with generated synthetic media — PASS; a real five-second, 150-frame run completed at both resolutions and removed the generated MP4s afterward.
- Hardware encoder detection and CPU fallback — PASS; this machine listed and smoke-tested both `h264_qsv` and `libx264`, selected `h264_qsv`, and a test forces the unusable-QSV branch to verify selection of `libx264`.
- Cached video proxies and bounded resources — PASS; API integration imports a generated video, serves the generated proxy with a 206 byte-range response, and cleanup/pruning bounds cache to 500 files / 2 GiB. Worker smoke and render tests exercise a real local encoder.
- Disk checks, maintenance cleanup, backup/restore and migration validation — PASS; low-space and stale-file cases are injected in worker tests. An API integration test created a tar backup, inspected its SQLite snapshot, deleted a record, restored the backup and verified the recovered record through the API and SQLite service. Restore validation checks the database integrity, required tables and applied migrations before replacement.
- Reliability failures including unavailable FFmpeg, corrupt media, cancellation and restart — PASS in isolated worker/API tests; no production user data was used.
- Diagnostics and secret-safe structured logs — PASS; web navigation and cleanup action are covered by UI tests, and API/worker diagnostics return capability summaries without provider keys or local paths.

## Phase 11 verification, 2026-11-27

- Real benchmark on Windows 11 build `10.0.26300`, Python 3.12.9, 24 logical CPUs, Intel64 Family 6 Model 151 Stepping 2. FFmpeg build reported `2026-02-09`; exact CPU product model was unavailable from the host. Both QSV and libx264 smoke tests passed.
- Preview: 360x640, 30 fps, 150 frames / 5 seconds; selected `h264_qsv`; wall time 2.596 s; encode plus validation 1.422 s; output 434,330 bytes; peak encoder working set 101,957,632 bytes. Reported free space moved from 750,546,898,944 to 750,546,460,672 bytes during the run.
- Final: 1080x1920, 30 fps, 150 frames / 5 seconds; selected `h264_qsv`; wall time 2.067 s; encode plus validation 2.078 s; output 4,494,516 bytes; peak encoder working set 214,208,512 bytes. Reported free space moved from 750,546,898,944 to 750,542,401,536 bytes during the run.
- Worker: `.venv\Scripts\python.exe -m pytest -q` — 25 passed, 1 upstream Starlette deprecation warning. `ruff check .` and `ruff format --check .` passed. The warning is emitted by the installed Starlette test client dependency.
- Web: `vitest run` — 16 passed across five files; TypeScript `tsc --noEmit`, production Vite build and ESLint passed.
- API: `tsc --noEmit -p tsconfig.build.json`, Nest build and ESLint passed. Full API `jest --runInBand` passed: five suites, 22 tests, including backup/restore and generated-media proxy/range integration.
- The benchmark was five seconds per profile and used synthetic `testsrc2`, not user footage. Hardware encoder availability is machine-specific; the CPU fallback is tested but this machine selected QSV during the benchmark. Remote CI was not run. These are the remaining performance coverage limits; no implementation blocker is known for the local acceptance criteria.
- Dependency installation was not required for Phase 11; pinned dependencies and lockfile remain unchanged. Corepack was unable to initialize its user-profile cache in this restricted Windows environment, so checks used workspace-local executables and the existing Python virtual environment.

## Phase 11 remaining work

- Stop at the Phase 12 boundary. Do not begin another phase until requested.
- For additional performance confidence, repeat the benchmark with real representative footage and longer duration on each target machine. Test a physical GPU-unavailable machine to observe the runtime CPU fallback there; current fallback selection was covered by a forced capability test.
- Phase 07 Piper synthesis, Phase 08 live external provider calls and Phase 09 live AI scene suggestions remain unverified as described above.

## Phase 12 completed

- Audited the existing phase acceptance sections and verified workspace builds/tests. Preserved the previous phases' code and recorded the remaining optional/live-provider and target-hardware checks without relabeling them as verified.
- Changed the PowerShell launcher to build and serve the production Vite bundle, launch the Nest API and FastAPI worker only on loopback, use configured ports/API origin/storage/database, wait for all three health endpoints, and roll back only processes started by a failed launch. PID records include process start-time ticks so PID reuse is not mistaken for a ReelForge service.
- Made setup repeatable and isolated-config capable. It uses frozen pnpm and locked uv dependencies, resolves the sample relative storage setting to an absolute path, writes a generated local token without printing it, generates the Noto font bundle and OFL notices into the selected storage root, and deploys only pending migrations. Existing database files are created only when missing.
- Fixed the font setup helper to respect `STORAGE_ROOT` and changed its integration fixture to build into disposable storage instead of depending on an existing user storage folder. Added a regression test that confirms repeated setup preserves a database sentinel project.
- Added environment-driven web API origin and dynamic CORS origin so a configured local API/web port pair works in a production preview build; worker port remains configurable. Added a runtime configuration regression test.
- Added the versioned one-row offline Batch Studio sample, with an API integration assertion that the sample preview is valid. Added user manual, troubleshooting, local API reference, release architecture notes, third-party notices, release checklist and sample instructions. Expanded Windows CI to include lint, Python tests and browser E2E. Added a production preview npm script.
- Added a source-license notice: no root project license declaration exists in this checkout. No license was invented; this blocks an open-source redistribution claim but not local use.

## Phase 12 files created or changed

- Setup and launch: `scripts/setup.ps1`, `scripts/start.ps1`, `scripts/stop.ps1`, `.github/workflows/ci.yml`.
- Runtime configuration: `apps/api/src/runtime-config.ts`, `apps/api/src/main.ts`, `apps/api/test/runtime-config.spec.ts`, `apps/web/src/api-origin.ts`, `apps/web/src/vite-env.d.ts`, API-consuming UI modules, `apps/web/package.json`.
- Setup/test fixtures: `services/media-engine/reelforge_worker/font_setup.py`, `services/media-engine/tests/test_font_setup.py`, `services/media-engine/tests/test_render.py`, `apps/api/test/render-queue.spec.ts`, `samples/morning-focus.json`, `samples/README.md`.
- Release documents: `ARCHITECTURE.md`, `docs/USER-MANUAL.md`, `docs/TROUBLESHOOTING.md`, `docs/API.md`, `docs/ARCHITECTURE.md`, `docs/THIRD-PARTY-NOTICES.md`, `docs/RELEASE-CHECKLIST.md`, `README.md`, `docs/STATUS.md`.

## Phase 12 acceptance criteria

- Audit prior implementation and preserve working features — PASS; all previous documented acceptance areas were reviewed. The full regression suite was rerun. Previously recorded live Piper/provider/browser seek and long-form performance limits remain explicitly unverified.
- Fresh Windows setup — PASS; setup installed/reused lockfile-pinned dependencies, built the licensed font bundle into an isolated new storage root and applied all seven migrations to a fresh SQLite database.
- Repeat setup and preserve user data — PASS; an isolated sentinel project row survived a second setup run, which reported no pending migrations. The original repository `.env` and `storage/database/reelforge.db` were not used or modified.
- Production frontend and local launcher — PASS; launcher built and served the production Vite bundle and reported healthy web/API/worker endpoints on custom loopback ports. The production asset contained the configured API origin and the served HTML was not the Vite development client.
- Create/import/edit/render/export workflow — PASS; a real run created a project, generated and imported synthetic MP4 media, saved a version containing video and text edits, queued a preview, downloaded its MP4, and validated H.264, 360x640, yuv420p and non-empty output with ffprobe.
- Offline path — PASS; the isolated config was copied from `.env.example` with optional provider values empty. The project/import/edit/render/export workflow completed without provider credentials or external content services (FFmpeg and installed local packages were used).
- Restart and final artifact recovery — PASS; launcher stop/start preserved the project, completed render job and downloaded file. The post-restart SHA-256 matched the export record. Existing integration tests also cover API/worker restart reconciliation of active work.
- Browser and unit/integration QA — PASS after fixing the isolated font fixture. The Edge editor workflow passes, API integration covers generated media/worker/database/migration/planner/batch/recovery paths, web component tests pass, and Python worker tests pass. Exact rerun totals and commands are in the verification section below.
- User-facing documentation, license notices, sample project and release checklist — PASS; files are linked from README. The project source-license declaration and optional-provider/desktop packaging items remain publishing decisions, not silently assumed.

## Phase 12 verification, 2026-11-27

- Fresh isolated setup: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 -EnvironmentPath <isolated config> -StorageRoot <isolated absolute root>` — passed; pnpm 10.26.0 frozen install, `uv sync --locked`, font generation and seven Prisma migrations. Repeated with the same root — passed with no pending migrations and the seeded project sentinel count still 1.
- Production launcher: `scripts/start.ps1 -EnvironmentPath <isolated config>` — passed at web `127.0.0.1:4173`, API `127.0.0.1:43017`, worker `127.0.0.1:48017`; stop/start both passed. All test data was under a unique ignored `storage/temp/phase12-release-*` root.
- Real local end-to-end command sequence: generated a five-second 360x640 testsrc2 MP4 with FFmpeg; called project create, raw video import/probe/proxy, manifest version save, preview queue, status poll and export download over the launched API; ffprobe verified H.264/yuv420p/360x640; after restart the API record and downloaded artifact SHA-256 matched. No live provider or social credentials were set.
- Browser E2E: `node .\run-e2e.mjs` from `apps/web` — 1 Microsoft Edge test passed. This existing UI E2E uses mocked API/socket responses; the separate launched-app API/worker workflow above exercises the actual backend and render artifact.
- Full TypeScript workspace `corepack pnpm build`, `corepack pnpm typecheck`, and `corepack pnpm lint` — passed. Full `corepack pnpm test` — passed: API 24 tests across five suites, web 16 tests across five files, render-schema 6 tests (46 total). The API integration suites rendered actual synthetic MP4s through FFmpeg.
- Worker `python -m ruff check .`, `python -m ruff format --check .`, and `python -m pytest -q` — passed; 27 tests, one existing Starlette/AnyIO deprecation warning.
- Setup prints Prisma's existing generator-output deprecation warning under Prisma 6.6.0. No dependency addition was needed. The GitHub Actions workflow was updated but not run remotely.

## Phase 12 remaining work

- Stop at the Phase 12 boundary; do not begin another phase until requested.
- Choose and add a root project source license before public redistribution. Desktop packaging and signing remain deferred.
- Remote GitHub Actions, the live cloud/Ollama/Pexels/Piper paths, actual browser seeking, and long-duration/real-footage hardware coverage remain unverified as detailed earlier. The application has not been certified across other Windows builds, FFmpeg builds, GPU drivers or machines.

## NVIDIA GPU rendering enhancement

- Added adaptive H.264 encoder selection with NVIDIA NVENC first, Intel Quick Sync second and CPU `libx264` last. Each listed encoder is run through a real bounded smoke encode using the same profile options as production; an unavailable or failing encoder is skipped, and diagnostics report the selected encoder and fallback reason.
- NVENC renders use FFmpeg `h264_nvenc`, preset `p4` and constant-QP profile values. The existing CPU composition/filter graph, text rasterization, API, database and UI remain CPU-based. This change accelerates the H.264 encode stage and does not claim full CUDA filter/decode acceleration.
- Diagnostics now reports NVIDIA NVENC readiness alongside Quick Sync and CPU readiness. README setup guidance includes the optional FFmpeg NVENC and NVIDIA driver requirements.
- The local execution host has an NVIDIA GeForce RTX 3060 12 GB with driver 610.88. Its FFmpeg lists NVENC, and the real `h264_nvenc` smoke output was verified by ffprobe as H.264/yuv420p 256x256. NVENC, Quick Sync and libx264 all passed the worker capability smoke test; NVENC was selected. Full preview/final worker render tests ran with the selected encoder and checked that the reported encoder matched the smoke-tested choice.
- A regression test deliberately gives NVENC an invalid FFmpeg option, then verifies the render retries with CPU libx264, produces a probe-valid MP4 and keeps progress monotonic. Encoder-choice tests also verify NVENC-to-QSV-to-CPU ordering.
- Verification: worker `pytest -q` — 32 passed, one existing Starlette/AnyIO deprecation warning; `ruff check .` and `ruff format --check .` passed. Workspace `corepack pnpm build`, `typecheck`, `lint` and `test` passed; TypeScript tests: API 24, web 16, render-schema 6 (46 total). Prettier and `git diff --check` passed.
- The user's separate laptop GPU (6 GB), its driver/FFmpeg combination and real-footage performance have not been exercised. NVENC will only be selected there if FFmpeg lists it and the runtime smoke test succeeds; otherwise ReelForge falls through to Quick Sync or CPU. CUDA decode/filter acceleration is not implemented: composition, text layers and audio processing remain CPU work.
