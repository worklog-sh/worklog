# init/wirers

Idempotent setup wirers invoked by `src/init/index.ts`.

- `bootstrap.ts`: creates default `~/.worklogrc` (if absent) and initializes the SQLite database through `openApp`.
- `fs-utils.ts`: shared atomic file writer and optional UTF-8 reader.
- `hooks.ts`: non-destructively removes legacy WorkLog marker blocks from `post-commit`, `post-merge`, and `post-checkout` via `src/hooks/installer.ts` (warns and leaves tracked `core.hooksPath` directories untouched).
- `mcp.ts`: safely merges the `worklog` MCP server entry into user-global Cursor, Claude Code, VS Code Copilot (`"servers"`), Copilot CLI, and Antigravity (`~/.gemini/config/mcp_config.json` + T3 Code provider configs) without clobbering existing keys or malformed JSON.
- `skills.ts`: upserts the `templates/skills/SKILL.md` playbook inside HTML comment markers (`<!-- >>> worklog-skill-start -->` ... `<!-- <<< worklog-skill-end -->`), including standalone skills for Copilot CLI (`~/.copilot/skills/worklog/SKILL.md`) and Antigravity (`~/.gemini/config/skills/worklog/SKILL.md`).

**Rules**
- Every wirer must support `dryRun: true` with zero filesystem or database writes.
- Never import SQLite here; always initialize storage through `openApp`.
- Never overwrite malformed JSON or unbalanced marker blocks; emit a `warning` step instead.
- Never follow symlinks or write outside the target root; preserve or clamp private config permissions (`0o600`).
