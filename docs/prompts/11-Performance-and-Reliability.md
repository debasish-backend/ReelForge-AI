# Phase 11 — Optimize and harden local studio

## Objective
Optimize and harden local studio for ReelForge AI.

## Implementation requirements
Benchmark preview and 1080p rendering with synthetic media; log wall time and resource observations. Detect and smoke-test h264_qsv, fallback to libx264; proxy caching, bounded threads, disk space checks, cleanup, backup/restore and schema migration tests. Harden loopback, upload limits, path handling, subprocess cancellation and secrets. Add structured logs and diagnostics screen.

## Acceptance criteria
Run failure injection for missing FFmpeg, disk space guard, corrupt media, cancellation and restart; backup/restore verified; actual benchmark results documented without invented hardware claims.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

