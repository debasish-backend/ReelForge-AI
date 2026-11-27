# Local release checklist

Use this checklist before using a new checkout or handing the local project to another Windows user. Do not call a release production-ready until all required checks below have evidence on the target Windows version.

## Source and dependencies

- [ ] Review pending Git changes; confirm no `.env`, runtime `storage`, generated binaries, provider responses or personal media are staged.
- [ ] Run `corepack pnpm install --frozen-lockfile` and `uv sync --locked --directory services/media-engine` from a clean dependency state.
- [ ] Confirm Node 24, Python 3.12, FFmpeg/ffprobe, H.264/AAC/FreeType/HarfBuzz capability and a supported browser are available.
- [ ] Run `scripts/setup.ps1` against an empty isolated storage root; inspect the generated font bundle/licenses and applied SQLite migrations.
- [ ] Run setup a second time against the same isolated root and confirm it is repeatable.

## QA

- [ ] Run TypeScript build, typecheck and lint across workspaces.
- [ ] Run API, web and render-schema unit/integration tests.
- [ ] Run Python pytest and Ruff checks.
- [ ] Run the Edge Playwright editor workflow.
- [ ] Start using `scripts/start.ps1`; confirm health checks for built web, API and worker.
- [ ] Confirm each process binds to `127.0.0.1` and the web UI serves the production Vite build.
- [ ] Complete create project, import synthetic media, edit/save, queue/render and download/export in isolated test storage. Inspect downloaded MP4 with ffprobe and check audio/caption artifacts where applicable.
- [ ] Confirm manual editing/rendering works without provider credentials or network after dependencies are installed.
- [ ] Stop and restart services; verify projects, media, completed export and persisted queue state recover.
- [ ] Create, inspect and restore a backup using only disposable QA data. Confirm failed/invalid restores preserve the original data.
- [ ] Inspect logs for errors and verify no keys, token values or arbitrary local paths are emitted.

## User-facing release materials

- [ ] Review [user manual](USER-MANUAL.md), [troubleshooting](TROUBLESHOOTING.md), [architecture](../ARCHITECTURE.md), [API reference](API.md), [third-party notices](THIRD-PARTY-NOTICES.md) and [sample batch](../samples/morning-focus.json).
- [ ] Verify setup, start, stop and uninstall preserve `STORAGE_ROOT` by default.
- [ ] Make a separate backup before updating an existing installation.
- [ ] Record target Windows build, FFmpeg build/encoders, test totals, benchmark scope, deviations and known limitations in `docs/STATUS.md`.

## Deferred or conditional

- Desktop installer/signing and automatic update support are deferred. ReelForge is launched from a local source checkout.
- Piper, Ollama, cloud AI and Pexels are optional. Test them only when the required local model or credentials are explicitly configured.
- No social publishing credentials or automated posting are part of the release.
- Long-form real-user-footage performance, broad device/driver compatibility and remote CI remain target-specific checks.
