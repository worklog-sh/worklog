# core

The main WorkLog logic.

- `thread-service.ts` — turns a CLI, hook, or agent note into one saved checkpoint, after hiding secrets and normalizing the project name
- `thread-queries.ts` — sorting, grouping, and `[STALE]` rules shared by `daily`, `read`, and `handoff`
- `redaction.ts` — the rules for spotting and hiding secrets
- `archive.ts` — hides completed threads after 14 days
- `views/` — read-only views for `read`, `daily`, and `handoff`, shared by the CLI and MCP server

**Rules**
- Use the storage interface, never SQLite directly.
- Hide secrets in anything the user wrote before saving it.
