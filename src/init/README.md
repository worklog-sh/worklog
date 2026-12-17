# init

Deterministic, idempotent onboarding for `worklog init` (WL-09).

- `types.ts`: shared runtime, detection, option, and step-result contracts.
- `detect.ts`: injectable environment detectors for Git, `worklog` on `PATH`, Cursor, Claude Code, VS Code Copilot (Stable & Insiders extensions + `.github/copilot-instructions.md`), Copilot CLI (`~/.copilot` or `COPILOT_HOME`), Gemini CLI, and Antigravity (`~/.gemini/antigravity`, `~/.gemini/config/`, T3 Code provider configs).
- `wirers/`: idempotent wirers for `~/.worklogrc` + DB bootstrap, legacy Git hook cleanup, MCP configs, and `SKILL.md` marker blocks.
- `prompt.ts`: deterministic, privacy-safe Markdown setup prompt for `worklog init --prompt`.
- `index.ts`: `runInit(runtime, options)` orchestrator.

**Rules**
- Never read `process.cwd()`, `os.homedir()`, or `process.env` directly; accept everything through `InitRuntime`.
- Zero LLM calls and zero SQLite imports outside `src/storage/`.
- Every write must be 100% idempotent and preserve existing user configuration.
