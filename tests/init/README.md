# tests/init

Hermetic unit and integration tests for `worklog init` (WL-09).

- `detect.test.ts`: environment detection for Git, tracked `core.hooksPath`, `PATH` binaries, Cursor, Claude Code, Copilot, Copilot CLI, and Gemini.
- `wirers.test.ts`: MCP JSON merging (Cursor, Claude Code, VS Code Copilot `"servers"`, Copilot CLI) and malformed-JSON safety, `SKILL.md` marker blocks, the standalone Copilot CLI skill, and `--prompt` generation.
- `init.test.ts`: end-to-end temp-dir integration tests for full setup, idempotency, preservation, `.husky/`, `--dry-run`, `--prompt`, skip flags, TTY prompt, and `<2s` runtime.
