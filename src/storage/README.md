# storage

Everything WorkLog saves goes through one interface, `StorageAdapter` (in `adapter.ts`). Right now there are two versions: SQLite on disk (`sqlite/`) and in memory, for tests.

## Checkpoints

A checkpoint is a short progress note on a thread of work.

- Checkpoints are never edited. To fix one, add a new one.
- Adding a checkpoint also updates its thread.
- A checkpoint dated earlier than the thread's last update doesn't change the thread.
- Hide secrets before saving.

## Git hooks

Git hooks must never slow down your commits.

- A hook waits at most 100 ms for the database. If it's busy, the hook saves the checkpoint to a spool folder and moves on.
- Why 100 ms: Windows stretches SQLite's waits by about 1.5?, so 100 ms keeps hooks under 200 ms.

## Spool

The spool is a folder of checkpoints that Git hooks couldn't save yet.

- WorkLog saves them to the database the next time it opens.
- Each file is private to you, and duplicates are skipped.
- Broken files are moved to `failed/` instead of being deleted.

**Rules**
- Both storage versions must pass the same tests (`__tests__/contract.ts`).
- Storage only throws WorkLog's own error types.
