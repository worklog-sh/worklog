# storage

Everything WorkLog saves goes through one interface, `StorageAdapter` (in `adapter.ts`). Right now there are two versions: SQLite on disk (`sqlite/`) and in memory, for tests.

## Threads and checkpoints

A thread is one piece of work (a task or branch). A checkpoint is a short progress note on a thread.

- A thread is `in_progress`, `blocked`, or `completed`. Archiving is separate (`archivedAt`) and only hides completed threads.
- `recordCheckpoint` saves the note and updates its thread in one transaction, so there's never a second open copy of the same work.
- With no thread ID, the newest open thread for the project (and branch) is reused; if none exists, a new one is created.
- Checkpoints are never edited. To fix one, add a new one.
- A checkpoint dated earlier than the thread's last update doesn't change the thread.
- Hide secrets before saving.

## Projects

Project names are normalized by `project-key.ts` (`WorkLog`, `worklog.git`, and a Git remote all become `worklog`). Aliases map other spellings to an existing project.

## Git hooks

Git hooks must never slow down your commits.

- A hook waits at most 100 ms for the database. If it's busy, the hook saves the checkpoint to a spool folder and moves on.
- Why 100 ms: Windows stretches SQLite's waits by about 1.5?, so 100 ms keeps hooks under 200 ms.

## Spool

The spool is a folder of checkpoints that Git hooks couldn't save yet.

- WorkLog saves them to the database the next time it opens.
- Each file is private to you, and duplicates are skipped.
- Broken files are moved to `failed/` instead of being deleted.
- Files written before the thread model (version 1) are still replayed.

**Rules**
- Both storage versions must pass the same tests (`__tests__/contract.ts`).
- Storage only throws WorkLog's own error types.
