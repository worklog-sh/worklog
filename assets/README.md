# Assets

Visual media embedded in the repository [README.md](../README.md):

- `logo.png` — Transparent `WorkLog_` wordmark logo.
- `demo-init.gif` — 1-command auto-setup clip (`npx worklog init`).
- `demo-mcp.gif` — Autonomous cross-agent handoff clip (Claude Code → Git `post-commit` hook → Cursor IDE via MCP).
- `demo-daily.gif` — Cross-project morning briefing clip (`wl daily`).

## Guidelines

- Keep README GIFs lightweight (`<= 3 MB` each) and legible at `700px` width.
- Keep raw `.mp4` exports out of Git (ignored via `*.mp4` in `.gitignore`).
- Assets are excluded from the published npm package (`"files"` in `package.json`).
