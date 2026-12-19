# views

Read-only views behind `worklog status` (bare `wl`), `worklog daily`, `worklog read`, `worklog handoff`, and `worklog recap`. The CLI and the MCP server (`read_logs`, `get_handoff`) call the same functions, so output is identical everywhere.

- `status-view.ts`: live open threads grouped by project, blocked first, `[STALE]` after 72 hours
- `daily-view.ts`: standup view — recently completed and active in-progress since last active day (or `--days`), plus all open blockers
- `read-view.ts`: filtered thread list (status, project, limit, archived)
- `handoff-view.ts`: copy-ready Markdown for a new agent session, at most 2,000 characters (about 500 tokens)
- `recap.ts`: windowed activity summary (`--week` / `--days 1..90`) grouped by project, completed vs. active
- `pagination.ts`: shared bounded paging helpers for threads and checkpoints
- `format.ts`: Markdown, JSON, and JSONL output
- `budget.ts`: `clip` and the token estimate (characters ÷ 4)
- `infer-project.ts`: finds the project for a folder from its `.git/config`, without running Git
- `project.ts`: `--project` lookup and the shared `ThreadView` shape

Views (`status`, `daily`, `read`, `handoff`) and MCP tools surface `Thread.title` and `Checkpoint.branch` cleanly when present.

**Handoff budget order:** drop the oldest checkpoints, then shorten the latest summary, and shorten the next step only as a last resort.

**Rules**
- Read only: never write, archive, or re-redact (text was redacted when it was saved).
- Pass the clock in as `now`; never call `new Date()` here.
- Same input, same output: fixed key order in JSON, `null` instead of missing fields.
