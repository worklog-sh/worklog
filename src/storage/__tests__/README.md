# storage tests

- `contract.ts` ? the tests every storage version must pass
- `sqlite-*.test.ts` ? SQLite-only tests: setup, errors, speed, and many processes at once
- `fixtures/` ? small programs the tests run as separate processes

**Rules**
- If every storage version should do it, test it in `contract.ts`.
- Speed tests check the 95th percentile, not a single run.
- Test "many processes at once" with real separate processes.
