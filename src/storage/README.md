# storage

The persistence boundary. All reads and writes go through `StorageAdapter` (`adapter.ts`).

- `types.ts` ? `Thread`, `Checkpoint`, filters, and config.
- `memory-adapter.ts` ? in-memory adapter for tests and `:memory:` use.
- `sqlite/` ? the SQLite adapter; see [sqlite/README.md](sqlite/README.md).
- `factory.ts`, `open.ts` ? build and open an adapter from config; `openStorage` also replays the spool.
- `spool.ts` ? file spool for Git hook writes that hit a locked database.
- `validation.ts`, `errors.ts` ? shared input validation and the `StorageError` hierarchy.

## Checkpoints

- Checkpoints are append-only; corrections are new checkpoints.
- Appending updates the parent thread in the same transaction.
- A checkpoint older than the thread's `updatedAt` does not change the thread's status or `updatedAt`.
- Callers must redact `summary` and `nextStep` before calling the adapter.

## Git hooks

- Hooks open storage with `busyTimeoutMs: GIT_HOOK_BUSY_TIMEOUT_MS` (100 ms) and `replaySpool: false`.
- On `ConnectionError` the hook writes the checkpoint to the spool and exits 0.
- SQLite's busy handler sleeps in steps that Windows rounds up to ~15.6 ms, so the real wait is ~1.5? the timeout; 100 ms keeps hooks under 200 ms p95.

## Spool

- One JSON file per checkpoint ID, written atomically (temp file + rename), mode 0600 in a 0700 folder.
- Replay applies records oldest first through the adapter; duplicates are skipped and invalid files move to `failed/`.
- A spooled thread is created only if missing; it never overwrites an existing thread.

## Rules

- Both adapters must pass the shared contract in `__tests__/contract.ts`.
- Adapter methods throw only `StorageError` subclasses.
