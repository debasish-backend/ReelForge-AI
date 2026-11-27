# Local API reference

The API listens on the configured loopback address (default `http://127.0.0.1:3000`) with the `/api/v1` prefix. All JSON routes return validated data or the standard `{ "code", "message", "details", "requestId" }` error envelope. Lists use `items`, `total`, `page` and `pageSize` when paginated. See the schemas and service methods in `apps/api/src/` for field-level validation.

The browser and API communicate over loopback. Provider secrets are read only by the API from `.env`. Worker routes use the internal token and are not public API routes. Do not bind the services to a LAN interface.

## Health and diagnostics

| Method | Route                         | Purpose                                                                  |
| ------ | ----------------------------- | ------------------------------------------------------------------------ |
| `GET`  | `/api/v1/health`              | API and SQLite readiness.                                                |
| `GET`  | `/api/v1/diagnostics`         | Storage, database, queue, proxy cache and worker/encoder status.         |
| `GET`  | `/api/v1/diagnostics/backup`  | Download a consistent `.tar.gz` backup.                                  |
| `POST` | `/api/v1/diagnostics/restore` | Replace local data from a validated `application/gzip` ReelForge backup. |
| `POST` | `/api/v1/diagnostics/cleanup` | Remove safe stale work and orphaned cache files.                         |

## Projects and assets

| Method                   | Route                                     | Purpose                                                                                            |
| ------------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET`, `POST`            | `/api/v1/projects`                        | Search/list projects or create one.                                                                |
| `GET`, `PATCH`, `DELETE` | `/api/v1/projects/:projectId`             | Read, rename or remove a project.                                                                  |
| `GET`, `POST`            | `/api/v1/projects/:projectId/versions`    | List or create immutable manifest snapshots.                                                       |
| `GET`                    | `/api/v1/assets`                          | Filter and paginate imported assets.                                                               |
| `POST`                   | `/api/v1/assets/import?kind=...&name=...` | Import raw `application/octet-stream` bytes; `license` and `source` are optional query parameters. |
| `GET`, `PATCH`, `DELETE` | `/api/v1/assets/:assetId`                 | Read/update safe metadata or remove an unreferenced asset.                                         |
| `GET`                    | `/api/v1/assets/:assetId/content`         | Stream original media; supports one HTTP byte range.                                               |
| `GET`                    | `/api/v1/assets/:assetId/thumbnail`       | Stream generated thumbnail.                                                                        |
| `GET`                    | `/api/v1/assets/:assetId/proxy`           | Stream cached video proxy; supports one HTTP byte range.                                           |

## Render queue and exports

| Method        | Route                               | Purpose                                                           |
| ------------- | ----------------------------------- | ----------------------------------------------------------------- |
| `GET`, `POST` | `/api/v1/render-jobs`               | List jobs or queue a saved project version for `preview`/`final`. |
| `GET`         | `/api/v1/render-jobs/:jobId`        | Read job, attempts, progress and export metadata.                 |
| `POST`        | `/api/v1/render-jobs/:jobId/cancel` | Cancel queued or active work.                                     |
| `POST`        | `/api/v1/render-jobs/:jobId/retry`  | Explicitly retry a failed job as a new attempt.                   |
| `GET`         | `/api/v1/render-jobs/:jobId/export` | Download a completed validated MP4; supports one byte range.      |

Socket.IO broadcasts `render.progress` and `render.status`; REST state remains authoritative. The API allows one active render.

## Templates, audio and content

| Method            | Route                                 | Purpose                                                                    |
| ----------------- | ------------------------------------- | -------------------------------------------------------------------------- |
| `GET`             | `/api/v1/templates`                   | List built-in templates.                                                   |
| `POST`            | `/api/v1/templates/:slug/instantiate` | Create a project/version from a template and optional brand/asset data.    |
| `GET`, `POST`     | `/api/v1/brand-profiles`              | List or create brand profiles.                                             |
| `PATCH`, `DELETE` | `/api/v1/brand-profiles/:id`          | Update or remove a brand profile.                                          |
| `GET`             | `/api/v1/audio-studio/voices`         | List locally installed Piper voice metadata.                               |
| `POST`            | `/api/v1/audio-studio/speech`         | Synthesize bounded text to WAV when a compatible local Piper is installed. |
| `GET`             | `/api/v1/content/providers`           | Report configured provider capabilities without returning credentials.     |
| `GET`, `POST`     | `/api/v1/content/ideas`               | List or create manual content ideas.                                       |
| `POST`            | `/api/v1/content/ideas/generate`      | Request optional provider-generated content.                               |
| `PATCH`, `DELETE` | `/api/v1/content/ideas/:id`           | Edit or delete an idea.                                                    |
| `GET`             | `/api/v1/stock/search`                | Optional Pexels search.                                                    |
| `POST`            | `/api/v1/stock/:mediaId/import`       | Import a validated, attributed stock result.                               |

## Batch director and planner

| Method                   | Route                                             | Purpose                                                             |
| ------------------------ | ------------------------------------------------- | ------------------------------------------------------------------- |
| `POST`                   | `/api/v1/batches/preview`                         | Validate CSV/JSON batch rows without saving.                        |
| `POST`                   | `/api/v1/batches/suggest-scenes`                  | Request optional AI suggestions for review.                         |
| `GET`, `POST`            | `/api/v1/batches`                                 | List or save reviewed batch drafts.                                 |
| `GET`                    | `/api/v1/batches/:batchId`                        | Read batch and per-reel state.                                      |
| `PATCH`                  | `/api/v1/batches/:batchId/items/:reelId`          | Edit a reel draft.                                                  |
| `POST`                   | `/api/v1/batches/:batchId/enqueue`                | Queue selected valid reel rows.                                     |
| `POST`                   | `/api/v1/batches/:batchId/cancel`                 | Cancel selected active/queued batch work.                           |
| `POST`                   | `/api/v1/batches/:batchId/retry`                  | Retry failed batch reels.                                           |
| `GET`                    | `/api/v1/batches/:batchId/items/:reelId/captions` | Download reel-specific SRT captions.                                |
| `GET`, `POST`            | `/api/v1/planner/calendar`                        | List a date range or create a platform post entry.                  |
| `GET`, `PATCH`, `DELETE` | `/api/v1/planner/calendar/:entryId`               | Read/edit/remove a calendar entry subject to published-state rules. |
| `GET`                    | `/api/v1/planner/exports`                         | List verified completed exports for planning.                       |
| `GET`                    | `/api/v1/planner/analytics`                       | Summarize only reported nullable metrics.                           |
| `POST`                   | `/api/v1/planner/calendar/:entryId/analytics`     | Save manually reported metrics.                                     |
| `GET`                    | `/api/v1/planner/exports.csv`                     | Download the selected calendar range as formula-safe CSV.           |
| `GET`                    | `/api/v1/planner/calendar/:entryId/bundle`        | Download a ready post's ZIP bundle.                                 |

## Worker API

The FastAPI worker defaults to `http://127.0.0.1:8001`. `GET /health` is used by the launcher. The following internal routes require `Authorization: Bearer <internal token>`:

| Method | Route                            | Purpose                                                                      |
| ------ | -------------------------------- | ---------------------------------------------------------------------------- |
| `POST` | `/internal/manifest/validate`    | Validate and normalize a render manifest.                                    |
| `POST` | `/internal/render`               | Submit a bounded render request; `Idempotency-Key` selects the attempt UUID. |
| `GET`  | `/internal/render/:jobId`        | Read worker job status.                                                      |
| `POST` | `/internal/render/:jobId/cancel` | Request cancellation for a worker-owned render.                              |
| `GET`  | `/internal/diagnostics`          | Report encoder, storage, shaping and worker status.                          |
| `POST` | `/internal/maintenance/cleanup`  | Remove safe stale worker files.                                              |
| `GET`  | `/internal/audio/voices`         | List discovered local Piper voices.                                          |
| `POST` | `/internal/audio/speech`         | Synthesize bounded text to WAV when Piper is installed.                      |

Media probing is part of the Node asset import pipeline; preview exports use the normal render-queue profile. There are no separate worker media-probe or preview routes. The token is generated during setup, held in process environment and never returned by diagnostics. Worker HTTP contracts are in `services/media-engine/reelforge_worker/main.py` and `models.py`.

## Request limits and safety

JSON requests are limited to 2 MiB. Imports, provider responses, archive member count/size, worker execution time and render concurrency are bounded. IDs select local files; callers cannot submit arbitrary filesystem paths or output names. Remote stock URLs are validated against approved hosts and redirects. Only one byte range per request is supported. Keep API and worker on loopback.
