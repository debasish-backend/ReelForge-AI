# Troubleshooting

## Setup fails before dependency installation

- Check `node --version` reports Node 24, `python --version` reports Python 3.12, and `uv`, `corepack`, `ffmpeg` and `ffprobe` are on `PATH`.
- Confirm network access for first-time package installation. The application itself and manual editing/rendering can run offline after setup; optional AI and stock providers cannot.
- Run setup again after correcting prerequisites. Dependency installs use the pnpm frozen lockfile and `uv sync --locked`.
- If Windows blocks scripts, invoke the documented PowerShell command with `-ExecutionPolicy Bypass` for that process only.

## A service does not start

- Run `scripts\start.ps1` from PowerShell and inspect `storage\logs\api.err.log`, `web.err.log` or `worker.err.log` under the configured storage root. These files contain operational errors; never include `.env` or provider credentials in a support report.
- Check that ports from `.env` (`WEB_PORT`, `API_PORT`, `WORKER_PORT`) are available. ReelForge binds all services to `127.0.0.1`; setup rejects a non-loopback host.
- If a port is occupied, stop the application that owns it or choose three free ports in `.env` and restart. The launcher builds the web app with the matching API origin and configures API CORS for the selected local web port.
- If a PID file refers to an older launcher or cannot be verified, the launcher leaves the process untouched. Check Task Manager and stop only the ReelForge process you identify; then remove the stale PID file under ReelForge's `pids` folder and retry.
- Use **Diagnostics** when the app is running. Its worker and encoder status helps distinguish a stopped worker from a missing FFmpeg encoder. If you expect NVIDIA acceleration, check that NVIDIA NVENC reports ready and selected; otherwise, install a compatible NVIDIA driver and FFmpeg build, or let the app continue with its detected fallback.

## Rendering errors

- FFmpeg must include `libx264`, AAC, `drawtext`, FreeType and HarfBuzz. NVIDIA encoding is optional and needs FFmpeg's `h264_nvenc` plus a working NVIDIA driver; Intel `h264_qsv` is also optional. Diagnostics smoke-tests each encoder and reports the selected option. ReelForge tries NVENC, then Quick Sync, then CPU `libx264`; it retries the next tested encoder if a hardware render fails.
- Check free space on the volume containing `STORAGE_ROOT`. Upload, proxy and render tasks preserve a free-space reserve and return a disk-space error when it would be exceeded.
- A corrupt or unsupported file fails probing during import. Re-encode it to a supported video/audio/image format rather than renaming its extension.
- Missing glyph errors mean the selected font lacks one or more characters. Use the included Noto Sans bundle or import a licensed font with Hindi, Odia or Latin coverage.
- The editor preview is an approximation for some effects and audio levels. Use a preview render to inspect FFmpeg output before a final export.

## SQLite and restore

- Close other ReelForge processes before manually moving database files. The API owns SQLite writes and applies migrations on startup.
- If the database is locked, stop services cleanly and retry. Do not delete SQLite `-wal` or `-shm` files while the API is running.
- Restore only a backup downloaded from ReelForge. The service validates archive paths, size bounds, SQLite integrity and migrations before swapping files. Keep the source archive unchanged and retry after freeing storage space if the restore reports insufficient space.
- If a restore fails, inspect the returned error and current library. The restore transaction rolls back its staged filesystem changes on failure; preserve both the original and backup for recovery.

## Optional providers

- Manual ideas, editing, rendering, batch planning, local backup and calendar use do not need a provider key.
- Ollama requires a local model. Cloud-compatible AI and Pexels require their corresponding settings in `.env`; keep keys out of browser forms, logs and source control. Restart services after changing `.env`.
- Piper synthesis is unavailable until Piper and a licensed compatible voice model are installed under the configured storage root. Imported audio remains available.

## Still blocked?

Capture the exact command and error text, app version, Windows version, and relevant redacted service log. Do not send `.env`, backup archives, personal media or provider keys. Check [Diagnostics in the user manual](USER-MANUAL.md#backups-and-recovery) and [the release checklist](RELEASE-CHECKLIST.md) before repeating an operation that replaces data.
