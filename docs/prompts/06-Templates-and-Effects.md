# Phase 06 — Reusable cinematic designs

## Objective
Reusable cinematic designs for ReelForge AI.

## Implementation requirements
Create six original templates: Midnight Rain, Ancient Wisdom, Dark Reality, Old Memories, Unspoken Love, Silent Diary. Use generated placeholders or user-imported assets, not unlicensed downloads. Add versioned template variables, brand profiles, watermark, typography, vignette, pan/zoom, fade and word/line reveal with grapheme-aware shaping. Implement template preview and duplication.

## Acceptance criteria
All six templates instantiate valid manifests and render with fixture assets; changing brand updates new projects without mutating old snapshots; unsupported effects rejected.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

