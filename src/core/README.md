# core

The main WorkLog logic.

- `index.ts` — public barrel for cross-folder imports (`cli/`, `mcp/`)
- `thread-service.ts` — turns a CLI, hook, or agent note into one saved checkpoint, after hiding secrets and normalizing the project name
- `thread-queries.ts` — sorting, grouping, and `[STALE]` rules shared by `status`, `read`, and `handoff`
- `redaction/` & `redaction.ts` — the deterministic rules and report engine for spotting and hiding secrets
- `app.ts` — opens storage and services from config; the only place the CLI gets storage
- `config/` — reads `~/.worklogrc` and `WORKLOG_*` env vars
- `edit-distance.ts` — "did you mean" suggestions for typos
- `git-branch.ts` — reads the current Git branch for checkpoint metadata
- `branch-drift.ts` — offline local Git check for one-time branch-drift hints on `wl add`
- `archive.ts` — hides completed threads after 14 days
- `nudges/` — local-first, once-ever CLI nudges (5-day GitHub star prompt)
- `telemetry/` — anonymous, opt-out CLI telemetry, first-run `stderr` notice, and `~/.worklogrc` preference updates
- `sync/` — zero-dependency HTTP sync client and engine for `worklog-sync` (`wl sync`)
- `updates/` — detached background npm update checks, CLI `stderr` notice, and once-per-release MCP update hint
- `views/` — read-only views for `status`, `daily`, `read`, `handoff`, and `recap`, shared by the CLI and MCP server

**Rules**
- Use the storage interface, never SQLite directly.
- Hide secrets in anything the user wrote before saving it.
