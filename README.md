# WorkLog

Local-first, zero-LLM context memory for developers who work across many repos, terminals, and AI agents.
Phase 1 ships a CLI, SQLite storage, Git hooks, and a local MCP server.

## Requirements

- Node.js 22.14 or newer (22 and 24 are tested in CI on Ubuntu and Windows).

## Scripts

- `npm test` runs the Vitest suite (test files run one at a time; see `vitest.config.ts`).
- `npm run typecheck` runs `tsc --noEmit`.

## Layout

- `src/` ? source code; see [src/README.md](src/README.md).
- `.github/` ? agent skills and CI; see [.github/README.md](.github/README.md).

## Rules

- Agent rules: [AGENTS.md](AGENTS.md). Code style: [CODE_STANDARDS.md](CODE_STANDARDS.md).
- Every folder has a README with its context and rules. Keep it current when the folder changes.
