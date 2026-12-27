# Workflows

- `ci.yml` — typechecks, tests, and runs a packaged CLI smoke test on every push to `main`, every PR, and nightly across Linux and Windows on Node 22 and 24.
- `macos-smoke.yml` — runs the same packaged CLI smoke test on macOS (Node 22) nightly and on manual runs. It is separate from CI because hosted macOS runners are often unavailable, and an unacquired runner would otherwise mark `main` red; it is not a required check.
- `release.yml` — triggered on `v*` tags (or manual `workflow_dispatch` dry-runs); verifies the tag matches `package.json`, runs checks and a packaged CLI smoke test, publishes `@worklog-sh/worklog` to npm with `--provenance` (via npm Trusted Publishing OIDC or `NPM_TOKEN`), and creates a GitHub Release.
- `publish-mcp.yml` — triggered on `v*` tags or manual `workflow_dispatch`; verifies the pinned `mcp-publisher` binary with Sigstore `cosign`, validates `server.json`, waits for the exact npm version + `mcpName`, and publishes to the Official MCP Registry via GitHub Actions OIDC (zero PATs).

**Rules**
- Test the same Node versions that `package.json` supports.
- Install with `npm ci --ignore-scripts`. The SQLite library ships ready-made binaries, and without this flag npm tries to compile it and fails.
- Keep top-level workflow permissions minimal (`contents: read`) and grant write/OIDC permissions only on publish jobs.
- Shared steps live in composite actions under `../actions`; keep required job names (for example `package smoke / ubuntu-latest / Node 22`) stable.
