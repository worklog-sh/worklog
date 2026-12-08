# src/__tests__

Architecture tests that scan the whole source tree.

- `architecture.test.ts` ? fails if production code outside `src/storage/sqlite/` imports a SQLite driver.

## Rules

- Add a test here when a rule in AGENTS.md can be checked mechanically.
