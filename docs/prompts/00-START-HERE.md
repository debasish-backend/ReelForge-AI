# ReelForge AI — Codex implementation kit
Copy AGENTS.md and ARCHITECTURE.md into the root of a new Git repository. Keep the numbered prompts in `docs/prompts/`. Open that repository in Codex. Paste the instruction below for each phase in numerical order, using a fresh session if needed. Do not submit all phases together.

```text
Read AGENTS.md, ARCHITECTURE.md and docs/prompts/01-Foundation.md. Implement that phase completely, run its checks and update docs/STATUS.md. Stop before the next phase.
```
Replace the filename for each subsequent phase. Review the diff and run the app between phases. If a phase fails, ask Codex to fix that phase before proceeding. Suggested recovery prompt: `Read docs/STATUS.md and the current phase. Reproduce failing checks, fix root causes without weakening tests, rerun checks and update status.`

Prerequisites: Windows 11, Git, a supported Node LTS (prefer 24), pnpm, Python 3.12, uv and an FFmpeg build with ffprobe, libx264 and AAC. Codex should verify installed versions rather than assume them. No Docker, Redis, paid API or GPU required. Internet is needed for initial dependency installation and optional online providers. The first usable reel should be produced in phase 02. The complete studio is the target of phase 12. These are implementation specifications, not an already tested application.

