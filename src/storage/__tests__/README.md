# storage tests

- `contract.ts` ? the shared `StorageAdapter` contract, run against every adapter.
- `sqlite-*.test.ts` ? SQLite-specific behavior: connection, migrations, errors and query plans, concurrency, performance.
- `sqlite-helpers.ts` ? temp folders, raw connections, worker processes, and p95.
- `fixtures/` ? helper programs; see [fixtures/README.md](fixtures/README.md).

## Rules

- Behavior every adapter must share goes in `contract.ts`, not in an adapter-specific file.
- Latency tests assert p95, never a single sample, and use enough samples for p95 to differ from the max.
- Concurrency tests use real processes, not async tasks in one process.
