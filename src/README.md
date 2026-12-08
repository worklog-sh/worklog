# src

The WorkLog source code.

- `core/` — the logic: saving progress notes, hiding secrets, archiving old work, and the `read`/`daily`/`handoff` views
- `cli/` — the `worklog` and `wl` commands; `bin.ts` starts them
- `storage/` — where data is saved
- `__tests__/` — checks that the folders follow the project rules

**Rules**
- Never call an AI model.
- Only `storage/sqlite/` talks to SQLite directly. Everything else goes through storage.
- Tests sit in a `__tests__/` folder next to the code they test.
