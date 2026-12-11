# Templates

Static templates shipped with the `@worklog-sh/worklog` package and installed by `worklog init`:

- `hooks/` — POSIX Git hook templates (`post-commit`, `post-merge`).
- `skills/` — Canonical `SKILL.md` template for non-MCP coding agents.

## Rules

- Never hardcode URLs, tokens, secrets, or local machine paths.
- Keep `templates/` included in `package.json` `"files"` when publishing.
