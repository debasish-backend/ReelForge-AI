# Phase 09 — Bulk reel generation

## Objective
Bulk reel generation for ReelForge AI.

## Implementation requirements
Implement CSV/JSON import with preview and row-level validation; map content to templates, scene timing and asset selection. Add deterministic rule-based director, optional AI scene suggestions, batch enqueue with limits, duplicate prevention, per-row errors, retry and export metadata. Keep user review before rendering.

## Acceptance criteria
Import mixed valid/invalid rows; valid jobs run sequentially; invalid rows show actionable errors; batch cancel and retry work; exported captions match reel IDs.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

