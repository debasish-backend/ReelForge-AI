# Phase 08 — Optional content and background discovery

## Objective
Optional content and background discovery for ReelForge AI.

## Implementation requirements
Implement provider interfaces for manual content, optional Ollama and configurable cloud adapters only with documented API and user keys. Structured content output: hook, scenes, durations, text, visual keywords, caption, hashtags. Validate AI JSON, allow editing, bound retries and timeouts. Add Pexels integration with attribution/license metadata, cache and rate-limit handling; restrict remote downloads to approved hosts and validate redirects. Never scrape Instagram.

## Acceptance criteria
Offline manual workflow works with no credentials; mock provider tests cover malformed output and rate limits; real external integrations marked unverified unless credentials and live checks available.

## Verification procedure
Run targeted unit and integration tests plus affected workspace build/typecheck. Add regression tests for each new behavior. Use temporary test databases and generated media; never modify real user projects. Capture actual command output summary in docs/STATUS.md.

## Codex execution contract
Read `AGENTS.md`, `ARCHITECTURE.md`, and `docs/STATUS.md` (if present) before editing. Inspect the repository and preserve working code. Implement this phase, not merely a plan. Do not implement later phases prematurely. Use real implementations, not fake success responses. If a dependency or external credential is unavailable, implement a usable offline path and explicitly record the blocker. Never invent test results. Run relevant tests, type checks and builds; record exact commands and outcomes. Update `docs/STATUS.md` with completed items, changed files, decisions, known limitations and next steps. Do not commit secrets, downloaded media or generated binaries. Do not perform destructive operations or push remotely without permission. Stop after this phase and report acceptance criteria individually.

