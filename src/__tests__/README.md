# src/__tests__

Tests that check the whole codebase follows the project rules (`architecture.test.ts`):
- SQLite driver isolation, composition-root storage construction, and no SQLite/`openStorage` imports in `cli/`, `mcp/`, or `hooks/`.
- Unidirectional layer imports (`core/` ↛ `cli/`/`mcp/`/`hooks/`; `storage/` ↛ `core/`/`cli/`/`mcp/`/`hooks/`).
- No hardcoded URLs or tokens in production sources.
- Every folder has a `README.md` (`OVERVIEW.md` in `.github/` so GitHub renders the root `README.md`, or `SKILL.md` in `.github/skills/*`), parent docs list their child folders, and non-root docs stay ≤ 50 lines.

**Rule:** if a rule in `AGENTS.md` can be checked automatically, add a test for it here.
