# WorkLog

WorkLog remembers what you're working on across repos, terminals, and AI agents, so you and your agents always know what's active, blocked, and next. Everything stays on your machine, and WorkLog never calls an AI model.

## Install

You need Node.js 22.14 or newer.

```
npm install -g @worklog-sh/worklog   # gives you `worklog` and `wl`
npx @worklog-sh/worklog --help       # or run it without installing
```

## Log a note

```
wl "fixed the flaky login test"
worklog add "waiting on API keys" --status blocked --next "ping infra"
```

| Flag | Meaning |
| :--- | :--- |
| `-p, --project <name>` | Project. Default: the Git repo, then `defaultProject`, then the folder name |
| `-s, --status <status>` | `in_progress` (default), `blocked`, or `completed` |
| `-n, --next <text>` | The next step |
| `-t, --thread <id>` | Add to this thread instead of the project's active one |
| `--db <path>` | Use this database file |

Run `worklog --help` for all commands.

## Settings

Settings come from, in order: flags, environment variables, `~/.worklogrc` (JSON), then defaults.

| `~/.worklogrc` key | Env var | Default |
| :--- | :--- | :--- |
| `dbPath` | `WORKLOG_DB_PATH` | `~/.worklog/log.db` |
| `defaultProject` | `WORKLOG_DEFAULT_PROJECT` | none |
| `archiveAfterDays` | `WORKLOG_ARCHIVE_AFTER_DAYS` | `14` |
| `telemetryEnabled` | `WORKLOG_TELEMETRY` | `true` (`DO_NOT_TRACK=1` or `WORKLOG_NO_TELEMETRY=1` turns it off) |
| `redact` | none | `true` (cannot be turned off) |

`WORKLOG_CONFIG` points to a different settings file.

## Telemetry

WorkLog sends anonymous CLI command counts (`event`, `command`, `cliVersion`, `os`, `arch`, `nodeVersion`) with a `<500ms` non-blocking timeout. It never collects repo names, project names, file paths, summaries, `next_step`, Git metadata, CLI flags, or persistent user IDs. Opt out anytime with `worklog telemetry off`, `WORKLOG_NO_TELEMETRY=1`, or `DO_NOT_TRACK=1`.

## Develop

```
npm install
npm test
```

## Where things are

- `src/` — the code
- `tests/` — integration test suites
- `templates/` — Git hook and agent skill templates
- `.github/` — CI and agent skills

Every folder has a short README like this one. Rules for agents are in [AGENTS.md](AGENTS.md).
