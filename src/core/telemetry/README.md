# telemetry

Anonymous, opt-out CLI usage telemetry (`WL-20`, `WL-21`).

- `constants.ts` — allowlisted command names, fields, timeout (`400ms`), and endpoint constant
- `payload.ts` — builds the 6-field payload (`event`, `command`, `cliVersion`, `os`, `arch`, `nodeVersion`)
- `opt-out.ts` — evaluates `DO_NOT_TRACK`, `WORKLOG_NO_TELEMETRY`, `WORKLOG_TELEMETRY`, and `telemetryEnabled`
- `transport.ts` — fire-and-forget `fetch` with `AbortController` (`<500ms`) and swallowed errors
- `notice.ts` — one-time `stderr` disclosure tracked via `~/.worklog/.telemetry-notice-shown`
- `rc-store.ts` — updates `telemetryEnabled` in `~/.worklogrc` (or `WORKLOG_CONFIG`) without clobbering keys
- `index.ts` — public barrel exporting `recordCliTelemetry`

**Rules**
- Never collect or transmit repo names, project names, paths, summaries, branches, flags, or user IDs.
- Never block, throw, or write to `stdout` (especially under `worklog mcp`).
- Validate `WORKLOG_TELEMETRY_ENDPOINT` (https-only except loopback, no credentials or private LAN/metadata hosts) and disable HTTP redirects (`redirect: 'error'`).
