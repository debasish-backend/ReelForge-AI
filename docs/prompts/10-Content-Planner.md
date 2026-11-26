# Phase 10 — Publishing preparation and analytics

## Objective
Publishing preparation and analytics for ReelForge AI.

## Implementation requirements
Implement calendar, draft/ready/published statuses, platform-specific caption and hashtag editing, manual published URL and metrics entry. Add dashboard with reach, watch time, saves, shares and follower conversion where inputs exist; no fabricated data. Export CSV and publishing bundles (MP4, caption, cover). Do not implement automatic posting.

## Acceptance criteria
Plan a week, link exports, mark published manually, enter metrics and verify calculations; missing data remains unknown; CSV and bundle export tested.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

