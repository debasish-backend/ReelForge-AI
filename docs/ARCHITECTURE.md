# Release architecture notes

The full manifest and persistence contracts are in the repository [architecture reference](../ARCHITECTURE.md). At local launch, `scripts/start.ps1` builds the TypeScript workspaces, applies only pending Prisma migrations to the configured local SQLite file, then starts three hidden, separately supervised loopback processes:

1. API: compiled NestJS app, owns SQLite and render queue transitions.
2. Web: Vite **preview** server serving the production `apps/web/dist` bundle. Its API origin is injected from the configured API port at build time.
3. Worker: the pinned Python virtual environment running FastAPI/Uvicorn; it owns FFmpeg subprocesses and files under the configured storage root.

The launcher writes PID and process-start-time records under `STORAGE_ROOT/pids`. Stop verifies both before terminating a recorded process, so a recycled Windows PID is not treated as the old service. Health checks use HTTP requests to loopback and roll back processes started by a failed launch. Logs go under `STORAGE_ROOT/logs`; no provider credentials are written by the launcher.

Setup supports an alternate environment file and absolute storage root for isolated installation and QA, for example `setup.ps1 -EnvironmentPath <path> -StorageRoot <absolute path>`. Pass the same environment file to `start.ps1` and `stop.ps1`. Setup never deletes a storage root. The generated Noto Sans bundle and license notices are placed under that configured root. SQLite's URL is generated for that root and pending migrations are applied by Prisma.

During maintenance backup/restore, the API pauses writes and the render queue. Backups use a SQLite snapshot and include imported assets, fonts and local voices. Restore stages and validates the archive, database and migration state before swapping files; failed swaps roll back. Derived video proxies are disposable and rebuilt when needed. See [the API reference](API.md) and [release checklist](RELEASE-CHECKLIST.md) for operational details.

For final H.264 encoding, the worker smoke-tests `h264_nvenc`, then `h264_qsv`, then `libx264`, and selects the first working encoder. If a hardware encoder fails during a render, it retries with the next smoke-tested encoder. NVIDIA NVENC accelerates encoding; the current composition/filter graph, text layers, audio processing, API and UI still run on the CPU. GPU selection is automatic and reported on the Diagnostics page.
