# Phase 05 — Modern timeline and preview

## Objective
Modern timeline and preview for ReelForge AI.

## Implementation requirements
Build responsive dark studio with project navigation, media bin, 9:16 canvas, inspector and timeline. Implement selection, drag, resize, trim, split, snapping, layer ordering, undo/redo, keyboard shortcuts, autosave with conflict handling, playback and audio controls. Use browser preview for supported effects and worker preview for fidelity. Add safe area guides and accessible controls.

## Acceptance criteria
Create a reel entirely through UI, save/reopen, undo/redo, preview and export; compare positions/timing with rendered fixture; Playwright covers primary workflow.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

