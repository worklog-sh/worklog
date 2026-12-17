# updates tests

Unit and compiled end-to-end tests for background update checks across CLI and MCP.

- `semver.test.ts` — SemVer 2.0.0 ordering, ANSI/injection rejection, and package-name validation
- `cache.test.ts` — corrupt JSON fallback, atomic `0o600` writes, TTL/backoff, and non-clobbering merges
- `guards.test.ts` — CLI vs MCP suppression matrix, opt-outs, and install-context formatting
- `worker.test.ts` — local mock HTTP registry tests for timeout, 256 KB cap, scoped names, and HTTPS guard
- `cli-integration.test.ts` — compiled `dist/bin.js` async refresh, 1-line `stderr` notice, and piped silence
- `mcp-integration.test.ts` — compiled `dist/bin.js mcp` stdio tests (0 B `stderr`, once-per-release hint, opt-outs)
