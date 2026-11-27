# ReelForge AI

ReelForge AI is a local-first studio for creating vertical short-form videos. Your projects, imported media, database and exports stay on your laptop. AI and stock providers are optional. ReelForge does not publish to social accounts automatically.

## Launch ReelForge on Windows

The current launcher targets **Windows 11** and has been verified with **Node.js 24**, **Python 3.12**, and a compatible FFmpeg build. Use a normal, non-administrator PowerShell window.

### 1. Install the prerequisites

Install these tools before setting up the project:

- **Git for Windows** — [git-scm.com/download/win](https://git-scm.com/download/win)
- **Node.js 24.x** — [nodejs.org/en/download](https://nodejs.org/en/download). Corepack is used to select the pnpm version pinned by this repository.
- **Python 3.12.x, 64-bit** — [python.org/downloads](https://www.python.org/downloads/). During installation, enable the option to add Python to PATH.
- **uv** — install using the [official uv instructions](https://docs.astral.sh/uv/getting-started/installation/).
- **FFmpeg and ffprobe** — install a Windows build from the [FFmpeg download page](https://ffmpeg.org/download.html), then add its bin folder to PATH. The build must include libx264, AAC, drawtext, FreeType and HarfBuzz. NVIDIA GPU acceleration also requires the h264_nvenc encoder in FFmpeg and a working NVIDIA driver; this is optional.

Close and reopen PowerShell after installing tools so PATH changes take effect.

Check that PowerShell can find the required commands and versions:

```powershell
git --version
node --version
corepack.cmd --version
python --version
uv --version
ffmpeg -version
ffprobe -version
```

Node should report version 24 and Python should report version 3.12. If another Python version is first on PATH, correct PATH so **python** resolves to Python 3.12 before continuing. FFmpeg's configuration should include HarfBuzz; its available filters and encoders should include drawtext and libx264:

```powershell
ffmpeg -buildconf | findstr /I harfbuzz
ffmpeg -filters | findstr drawtext
ffmpeg -encoders | findstr libx264
```

If one of these commands is missing or returns no matching FFmpeg feature, install a compatible build before continuing. Check for NVIDIA NVENC with:

```powershell
ffmpeg -encoders | findstr h264_nvenc
```

ReelForge runs a real encoder smoke test and prefers NVIDIA NVENC, then Intel Quick Sync, then the CPU libx264 encoder. A listed encoder is used only if the smoke test passes; if a GPU, driver or FFmpeg build cannot render, the app falls back to the next available encoder. The video composition filters and text layers still run on the CPU; NVENC accelerates H.264 encoding, not every operation in the app.

### 2. Get the project

Clone the repository, then enter its folder:

```powershell
git clone https://github.com/debasish-backend/ReelForge-AI.git
Set-Location .\ReelForge-AI
```

If you already have the project folder, open PowerShell there instead. The setup and launch commands below must be run from the repository root, the folder containing **scripts** and **package.json**.

### 3. Set up the laptop

Run setup once:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

Setup installs the locked JavaScript and Python dependencies, creates the local configuration file **.env** if needed, generates the licensed Noto font bundle, creates the local storage folders and applies database migrations. The first run needs internet access to download dependencies and fonts. Setup can be run again later; it does not recreate an existing database.

By default, all project data is stored in the repository's **storage** folder. To keep data in another location, pass an absolute storage path:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 -StorageRoot "D:\ReelForgeData"
```

Keep **.env** and the configured storage folder private. The setup script generates a local service token in .env. Do not paste that token into the browser, share it, or commit .env.

### 4. Start the app

Start the web app, API and media worker together:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1
```

The launcher builds the production web app, starts the local services, and checks their health. When it reports that they are healthy, open **http://127.0.0.1:5173** in a browser.

Keep the project folder and configured storage location in place while ReelForge is running. The launcher defaults to web port 5173, API port 3000 and worker port 8001. If a port is already in use, change the matching port value in **.env**, then run the launcher again. Keep all three host values set to **127.0.0.1**.

### 5. Stop and start again

To stop the services, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop.ps1
```

Stopping ReelForge does not delete projects, media or exports. To use the app again, run the start command from the project root and reopen the local web address.

Logs are stored under **storage/logs** by default. If startup fails, check the error logs there and see the [troubleshooting guide](docs/TROUBLESHOOTING.md).

## How to use ReelForge: from idea to exported reel

1. **Choose a starting point.** In the Library, create a project, or open Templates to start from a preset. You can also use Batch Studio to prepare several draft reels from a CSV or JSON file. A provider key is not needed for a basic project or batch.
2. **Add your media.** Import video, images, audio or fonts that you own or are licensed to use. ReelForge checks the media, records its source and license details when provided, and adds it to the local library. A generated background is available when a project has no visual media.
3. **Edit the reel.** Open the project workspace. Add media to the timeline, set its timing, add and style text, and arrange audio. Your edits are saved as project versions. Use the editor preview to review timing and composition.
4. **Render a review copy.** Choose **Queue preview** for a 360×640 render. Open **Render queue** to follow progress and review the downloaded MP4.
5. **Make the final export.** Correct any issues in the editor, then choose **Queue final export** for a 1080×1920 video. Wait for the job to report **Completed** before downloading the verified MP4.
6. **Prepare the post if needed.** Content Planner can organize dates, platform-specific captions, covers and manually entered analytics. Batch Studio offers per-reel exports and captions. You can post the downloaded files yourself; ReelForge does not post for you.

For a first run without your own media, open **Batch Studio**, load **samples/morning-focus.json**, preview and save the draft, then queue its reel. It uses a generated background and works without AI or stock-provider credentials. For narration, imported audio works without Piper; Piper and voice models are optional. **Ideas & stock** also supports offline manual drafts. Ollama, an OpenAI-compatible service and Pexels are optional integrations that require separate setup and, in some cases, credentials.

## Data, backups and recovery

The default database, media, fonts, render jobs, exports, cache and logs are under **storage**. A custom storage root is set in **.env** by setup. Open **Diagnostics** in the app to inspect storage and create a full backup. Keep the backup outside the storage folder, preferably on another drive.

Restoring a backup replaces the current database and imported media folders. Download a current backup first, then use Diagnostics and type **RESTORE** when prompted. Safe cleanup removes stale temporary work and orphaned cache files; it preserves active jobs, projects and referenced media.

For uninstall guidance that preserves your data, read the [user manual](docs/USER-MANUAL.md). Do not delete the configured storage folder unless you intend to permanently remove its projects and media.

## Developer checks

From the repository root, run the workspace checks:

```powershell
corepack pnpm build
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test
uv run --directory services/media-engine pytest -q
uv run --directory services/media-engine ruff check .
```

To run the web and API in development mode, use **corepack pnpm dev**. The three-service production-style local launcher is **scripts/start.ps1**.

## More information

- [User manual](docs/USER-MANUAL.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [API reference](docs/API.md)
- [Architecture notes](docs/ARCHITECTURE.md)
- [Third-party notices](docs/THIRD-PARTY-NOTICES.md)
- [Release checklist](docs/RELEASE-CHECKLIST.md)
- [Implementation status and verified test results](docs/STATUS.md)
