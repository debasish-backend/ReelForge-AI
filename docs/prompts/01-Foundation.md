# Phase 01 — Repository and runtime foundation

## Objective
Repository and runtime foundation for ReelForge AI.

## Implementation requirements
Create workspace, React shell, NestJS API, FastAPI worker, SQLite migration, shared manifest schema and sample fixtures. Add .env.example, PowerShell setup/start/stop scripts, health endpoints, lint/typecheck/test commands and CI. Implement local token and storage root validation. Document ports and prerequisites.

## Acceptance criteria
All three services start; API and worker health work; valid manifest accepted by both validators and invalid fixture rejected; migration persists after restart; clean builds.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

