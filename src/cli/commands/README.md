# commands

One file per CLI command, registered lazily in `index.ts`.

- `add.ts`: `worklog add "<note>"` / `wl "<note>"` (`-p`, `-s`, `-n`, `-t`, `-b`, `--source`, `--json | --jsonl`, `--db`)
- `start.ts`: `worklog start "<title>"` / `wl start "<title>"` (`-p`, `-n`, `--next`, `-b`, `--db`)
- `use.ts`: `worklog use [<query>]` / `wl use [<query>]` (`-p`, `--db`)
- `done.ts`: `worklog done ["<note>"]` / `wl done ["<note>"]` (`-t`, `-p`, `-b`, `--db`)
- `read.ts`: `worklog read [--active | --status <s>] [--project <name>] [--limit <n>] [--json | --jsonl] [--include-archived]`
- `status.ts`: `worklog status [--project <name>] [--json]` (also the default for bare `wl`)
- `daily.ts`: `worklog daily [--days <n>] [--project <name>] [--json]`
- `handoff.ts`: `worklog handoff [--thread <id> | --project <name>] [--limit <n>] [--json]`
- `recap.ts`: `worklog recap [--week | --days <n>] [--project <name>] [--json | --jsonl]`
- `telemetry.ts`: `worklog telemetry <on|off|status>`
- `feedback.ts`: `worklog feedback [--title <text>] [--bug | --feature] [--no-open]`
- `init.ts`: `worklog init [-y|--yes] [--dry-run] [--prompt] [--skip-mcp] [--skip-skills] [--json] [--db <path>]`
- `mcp.ts`: `worklog mcp [--db <path>]` (MCP stdio server; emits one silent startup telemetry ping when enabled)
- `sync.ts`: `worklog sync [--push-only | --pull-only] [--db <path>] [--json]` plus `token [--rotate]`, `setup <url> [--url <url>] [--token <t>]`, and `code`
- `cloud.ts`: `worklog cloud [--open] [--json]` (sync configuration status and Phase 2 Cloud & Team waitlist)
- `io.ts`: shared option helpers, storage lifecycle runner, and direct test I/O

**Exit codes:** `0` success (including "nothing found"), `1` unknown project, missing thread, or storage/config error, `2` bad flags.

**Rules**
- Get storage only through `ctx.openApp` (or receive an open `ViewStorage` in direct runners) and always close what you open.
- Read-view logic lives in `core/views/`; commands only parse flags and print.
