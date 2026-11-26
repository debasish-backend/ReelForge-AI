# Phase 02 — First real reel from JSON

## Objective
First real reel from JSON for ReelForge AI.

## Implementation requirements
Implement worker CLI and internal render endpoint. Use FFmpeg/ffprobe argument arrays; synthetic background fixture; crop/scale/loop, text overlay, fades, optional audio, MP4 output. Use Pillow RAQM or equivalent HarfBuzz shaping with licensed Hindi/Odia fonts; verify availability and fail clearly. Render text to transparent layers, handle wrapping and safe areas. Implement progress parsing, timeout, cleanup and atomic output rename.

## Acceptance criteria
Generate a real 15-second 1080x1920 reel and 360x640 preview from fixture; ffprobe confirms codec, dimensions and duration; inspect Hindi/Odia glyphs visually; invalid manifest and missing asset fail clearly.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

