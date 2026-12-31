# storage

Everything WorkLog saves goes through one interface, `StorageAdapter` (in `adapter.ts`). Right now there are two versions: SQLite on disk (`sqlite/`) and in memory, for tests. Cross-folder consumers (`core/`, `cli/`, `mcp/`) import shared types, errors, and helpers from `contracts.ts`, which never loads SQLite or `openStorage`.

## Threads and checkpoints

A thread is a single logical task or user story with a human-readable `title`, decoupled from Git branches. A checkpoint is an immutable progress note on a thread.

- A thread is `in_progress`, `blocked`, or `completed`. Archiving is separate (`archivedAt`) and only hides completed threads.
- `recordCheckpoint` saves the note and updates its thread in one transaction, so there's never a second open copy of the same work.
- Each project tracks one currently active thread for default CLI writes (`wl "<note>"`, `wl done`); MCP `log_checkpoint` always targets an explicit `threadId`, and switching Git branches never auto-splits or creates a thread.
- The current Git branch is stored as optional metadata (`branch: string | null`) on each checkpoint, not as a thread's identity key.
- Checkpoints are never edited. To fix one, add a new one.
- A checkpoint dated earlier than the thread's last update doesn't change the thread.
- Hide secrets before saving.

## Projects

Project names are normalized by `project-key.ts` (`WorkLog`, `worklog.git`, and a Git remote all become `worklog`). Aliases map other spellings to an existing project.

## Spool (`source: 'git'` fallback)

The spool is a folder of checkpoints that a `source: 'git'` write couldn't save immediately due to a short busy timeout (100 ms):

- WorkLog saves them to the database the next time it opens.
- Each file is private to you, and duplicates are skipped.
- Broken files are moved to `failed/` instead of being deleted.
- Files written before the thread model (version 1) are still replayed.

**Rules**
- Both storage versions must pass the same tests (`__tests__/contract.ts`).
- Storage only throws WorkLog's own error types.
- Migration v4 adds `sync_state` and `sync_pushed_checkpoints` for optional `wl sync` (never overwriting local `activeThreadId` for open threads).
