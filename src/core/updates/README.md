# updates

Deterministic, opt-out background update checking for interactive CLI runs and `worklog mcp`.

- `types.ts` — cache schema, intervals, env constants, and notifier context types
- `semver.ts` — strict SemVer 2.0.0 validation/comparison and package-name checks
- `cache.ts` — safe JSON reading, atomic `0o600` temp+rename writes (bounded retry on transient Windows `EPERM`/`EBUSY` locks), and non-clobbering merges for `~/.worklog/update-check.json`
- `guards.ts` — separate CLI and MCP suppression rules (TTY, CI, opt-outs, config flags)
- `format.ts` — package-manager detection (`npm`/`pnpm`/`bun`/`npx`) and notice/hint formatters
- `worker.ts` — detached background worker performing a plain HTTPS GET to the npm registry `/latest` endpoint
- `index.ts` — public `checkAndNotifyUpdate` (CLI) and `createMcpUpdateNotifier` (MCP) APIs

**Rules**
- Zero new runtime dependencies and zero SQLite imports.
- Never send WorkLog telemetry, repo names, paths, or identifiers—only `Accept: application/json`.
- Never write to `stdout` from this module; write to `stderr` only on interactive CLI runs.
- Never throw or block the parent command or MCP server.
