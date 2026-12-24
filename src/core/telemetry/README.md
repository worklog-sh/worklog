# telemetry

Anonymous, opt-out CLI usage telemetry (`WL-20`, `WL-21`).

- `constants.ts` — allowlisted command names, fields, agent/tool enums, timeout (`400ms`), and endpoint constant
- `agents.ts` — maps a raw MCP `clientInfo.name` to a fixed agent enum (`other` when unknown; raw names are never sent)
- `payload.ts` — builds the 6 base fields (`event`, `command`, `cliVersion`, `os`, `arch`, `nodeVersion`) plus optional enum extras: `agent` (only `mcp`/`mcp_tool`), `tool` (required on `mcp_tool`), `agents` (only `init`)
- `opt-out.ts` — evaluates `DO_NOT_TRACK`, `WORKLOG_NO_TELEMETRY`, `WORKLOG_TELEMETRY`, CI env vars (`CI`, `GITHUB_ACTIONS`), and `telemetryEnabled`
- `transport.ts` — fire-and-forget `fetch` with `AbortController` (`<500ms`) and swallowed errors
- `notice.ts` — one-time `stderr` disclosure tracked via `~/.worklog/.telemetry-notice-shown-v2` (bump the suffix when collected fields change) (always suppressed for `mcp`/`mcp_tool`)
- `rc-store.ts` — updates `telemetryEnabled` in `~/.worklogrc` (or `WORKLOG_CONFIG`) without clobbering keys
- `index.ts` — public barrel exporting `recordCliTelemetry` (the MCP server calls it silently after the client handshake and once per tool per session)

**Rules**
- Never collect or transmit repo names, project names, paths, summaries, branches, flags, or user IDs.
- Never block, throw, or write to `stdout` (and never write notices to `stderr` under `worklog mcp`).
- Validate `WORKLOG_TELEMETRY_ENDPOINT` (https-only except loopback, no credentials or private LAN/metadata hosts) and disable HTTP redirects (`redirect: 'error'`).
