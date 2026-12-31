# config

Loads user settings from `~/.worklogrc` and `WORKLOG_*` environment variables.

## Order

For each setting, the first one found wins: CLI flag, then environment variable, then `~/.worklogrc`, then the default.

| Setting | `~/.worklogrc` | Environment | Flag | Default |
| :--- | :--- | :--- | :--- | :--- |
| Database file | `dbPath` | `WORKLOG_DB_PATH` | `--db` | `~/.worklog/log.db` |
| Project when not in Git | `defaultProject` | `WORKLOG_DEFAULT_PROJECT` | | folder name |
| Days before completed work is archived | `archiveAfterDays` (1–3650) | `WORKLOG_ARCHIVE_AFTER_DAYS` | | `14` |
| Anonymous telemetry | `telemetryEnabled` | `WORKLOG_TELEMETRY` (`1`/`0`) | | `true` |
| Background update checks | `updateCheckEnabled` | `NO_UPDATE_NOTIFIER` / `WORKLOG_NO_UPDATE_NOTIFIER` | | `true` |
| MCP update metadata hint | `mcpUpdateNotice` | | | `true` |
| One-time GitHub star prompt | `starPromptEnabled` | `WORKLOG_NO_STAR_PROMPT` | | `true` |
| Sync server URL | `syncUrl` | `WORKLOG_SYNC_URL` | | *(unset)* |
| Sync bearer token | `syncToken` | `WORKLOG_SYNC_TOKEN` | | *(unset)* |
| Hide secrets | `redact` (only `true`) | | | `true` |

- `DO_NOT_TRACK=1` or `WORKLOG_NO_TELEMETRY=1` always turns telemetry off.
- `WORKLOG_CONFIG=<file>` reads that file instead of `~/.worklogrc`.
- Empty environment variables are ignored.
- `rc-writer.ts` atomically merges validated updates into `~/.worklogrc` with `0600` permissions (rejecting symlinks).

## The file

Strict JSON. A missing file is fine. Paths must be absolute or start with `~/`.

```json
{ "dbPath": "~/.worklog/log.db", "defaultProject": "notes", "archiveAfterDays": 14 }
```

**Rules**
- Unknown keys, wrong types, and bad values stop the command with a clear error (exit 1).
- Error messages name the key, never its value or the file's full path.
- Redaction can't be turned off (`redact: false` is an error).
- Never hardcode tokens, URLs, or personal paths here.
