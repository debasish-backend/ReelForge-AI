# ReelForge AI user manual

ReelForge is a local studio for making vertical short videos. Your projects, imported files, exports and settings stay in the configured local storage folder. AI and stock search are optional. ReelForge does not publish to social accounts.

## Start the studio

1. Install the prerequisites listed in [README.md](../README.md).
2. In PowerShell, from the project folder, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1` once.
3. Run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1` and open `http://127.0.0.1:5173`.
4. Use `scripts\stop.ps1` to stop the local services. Stopping the app does not remove projects or media.

The first setup downloads pinned application dependencies, prepares the included Noto Sans font bundle and creates the local SQLite database. Keep the storage folder and `.env` private. The internal token in `.env` is only used for service-to-service calls; do not paste it into a browser or share it.

## Make and export a reel

1. In **Library**, create a project. Import a video, image, audio file or font you own or are licensed to use. The library probes file contents and records the source/license fields you provide.
2. Open the project editor. Add media from the bin to the timeline, add text, set timing and typography, and preview with the playhead. Use undo/redo and keyboard shortcuts shown by the editor controls.
3. Wait for the version indicator to show the latest edits are saved. Choose **Queue preview** to review a small render or **Queue final export** for 1080x1920 output.
4. Open **Render queue** to see progress. Download an export only when the job reports **Completed**. A failed job shows its error and can be retried explicitly.

For a starter batch, open **Batch studio**, load `samples/morning-focus.json`, preview the rows, save the draft and review it before queuing. The sample uses the generated background and needs no imported stock media or provider key.

## Use templates, audio and planning

- **Templates** create projects from the included original looks. You can use the generated background or choose imported local media and brand settings.
- **Audio studio** can create script captions and use a local Piper installation if compatible voice models are installed. Piper is optional; imported narration and music work without it.
- **Ideas & stock** supports manual content drafts offline. Ollama, OpenAI-compatible services and Pexels are optional and require explicit local configuration. Review provider and asset licenses before use.
- **Content planner** organizes post dates and separate platform captions. Mark a post published only after posting it yourself. Metrics are manually entered and may be left unknown.

## Backups and recovery

Open **Diagnostics** to inspect local storage, database, queue, renderer and proxy-cache status. **Download full backup** creates a `.tar.gz` containing the SQLite snapshot and imported assets, fonts and voice models. Keep backups on a separate drive.

Restore replaces the current database and imported media folders. Download a current backup first, select a ReelForge backup and type `RESTORE` before pressing **Restore backup**. If restore is rejected, the current data remains in place. Restart the app after restoring and confirm expected projects and assets appear.

**Run safe cleanup** removes old interrupted work and orphaned cache files. It preserves active jobs, recent uploads, projects, completed exports and referenced media.

## Uninstall without losing work

1. Run `scripts\stop.ps1`.
2. Download a backup from **Diagnostics** and verify it is non-empty.
3. Remove the source checkout and dependency caches (`node_modules`, `.venv`, `.cache`) only after stopping services.
4. Keep the configured storage folder and `.env` if you may return. They contain your database, media, exports, local token and optional provider configuration.

To remove local data permanently, first verify the exact `STORAGE_ROOT` in `.env`, make and verify an external backup, then remove only that directory yourself. Setup, stop and uninstall instructions never erase it automatically.
