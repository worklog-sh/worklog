# Assets

Visual media for the repository and [README.md](../README.md):

- `logo.png` — Transparent `WorkLog_` wordmark logo (light-on-dark brand asset used in demo end cards, not embedded directly in `README.md`).
- `demo-init.gif` — 1-command auto-setup clip (`npx @worklog-sh/worklog init`), embedded in `README.md`.
- `demo-mcp.gif` — Cross-agent handoff clip (Claude Code `log_checkpoint` with explicit `threadId` & redaction → terminal `wl` note preserving sticky `Next:` → Cursor IDE `get_handoff` via MCP), embedded in `README.md`.
- `demo-daily.gif` — Cross-project morning briefing clip (`wl daily`), embedded in `README.md`.

## Guidelines

- Keep README GIFs lightweight (`<= 3 MB` each) and legible at `700px` width.
- Keep raw `.mp4` exports out of Git (ignored via `*.mp4` in `.gitignore`).
- Assets are excluded from the published npm package (`"files"` in `package.json`).
