# Phase 12 — Complete local release

## Objective
Complete local release for ReelForge AI.

## Implementation requirements
Audit all phase criteria, fix integration gaps, run unit/integration/E2E suite, build production frontend and local launcher. Provide Windows setup, troubleshooting, user manual, architecture/API docs, license notices, sample project and release checklist. Ensure setup is repeatable and uninstall/cleanup instructions preserve user data by default. Optional desktop packaging is deferred unless explicitly requested.

## Acceptance criteria
Fresh setup on available environment, end-to-end create/import/edit/render/export workflow, offline run, restart recovery and final artifact inspection. Record Windows-specific checks not run if environment is not Windows; no release-ready claim until verified.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

