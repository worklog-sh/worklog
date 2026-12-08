# commands

One file per CLI command. Each exports a parser, a runner, and a `xxxCommand(storage, argv, io)` helper that returns the exit code.

- `read.ts`: `worklog read [--active | --status <s>] [--project <name>] [--limit <n>] [--json | --jsonl] [--include-archived]`
- `daily.ts`: `worklog daily [--project <name>] [--json]`
- `handoff.ts`: `worklog handoff [--thread <id> | --project <name>] [--limit <n>] [--json]`
- `io.ts`: shared streams, flag parsing, and exit codes

**Exit codes:** `0` success (including "nothing found"), `1` unknown project or thread, `2` bad flags.

**Rules**
- Commands receive an open storage adapter; they never open or close it.
- All logic lives in `core/views/`; commands only parse flags and print.
