# Phase 03 — Persistent project and media library

## Objective
Persistent project and media library for ReelForge AI.

## Implementation requirements
Implement Project, ProjectVersion and Asset migrations and CRUD; import video/image/audio/font with size limits, probe, checksum deduplication, thumbnails, metadata and license fields. Implement safe asset serving with range support, deletion reference checks, project version snapshots and paginated endpoints. Build library and project screens.

## Acceptance criteria
Import synthetic media, reopen project after restart, seek video in browser, reject traversal and invalid uploads, prevent deleting referenced assets; integration tests pass.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

