# WL-05: SQLite Storage Adapter

**Status:** Draft · **Phase:** 1 (P0) · **Depends on:** WL-04 (`src/storage/`)

## Goal

Add `SqliteStorageAdapter`, implementing the WL-04 `StorageAdapter` contract (`Thread`/`Checkpoint`) on a local SQLite file at `~/.worklog/log.db` by default. It must be safe when the CLI, MCP server, and Git hooks use the database at once, with reads and writes under 50 ms. Only `src/storage/sqlite/**` may import the driver. The WL-04 contract suite is the acceptance bar, and the in-memory adapter defines reference behavior.

## Decisions

| Topic | Decision |
| :--- | :--- |
| Driver | **`better-sqlite3`**: mature, fast, prebuilt binaries for Node 22/24. Fallback: `node:sqlite` (still experimental). |
| Durability | WAL + `synchronous = NORMAL`. A crash never loses a commit; a power loss may roll back the last few, never corrupts. |
| Locked DB in a Git hook | Wait up to 150 ms, then write the checkpoint to a spool file. The next normal open replays it. |
| Enums | Validated in TypeScript only (no SQL `CHECK`), so WL-06 can add values without a table rebuild. |
| No WAL support (SMB/NFS) | `init()` fails with `ConnectionError`; no silent fallback. |
| `supersedesId` | Deferred; not in the WL-04 contract. |
| Tests | Colocated in `src/storage/__tests__/`. |

Packages: `engines.node` becomes `>=22.14.0` (better-sqlite3 v13 crashes the process on older Node; `loadDriver()` guards this with a `ConnectionError`); add `better-sqlite3`; add dev deps `@types/better-sqlite3` and `tsx` (for test worker processes).

## Config and lifecycle

```ts
export type SqliteStorageConfig = {
  type: 'sqlite';
  dbPath?: string;        // absolute, '~'-prefixed, or ':memory:'; default ~/.worklog/log.db
  busyTimeoutMs?: number; // 0–60000, default 5000; Git hooks pass 150
};
```

**`init()`** is idempotent; concurrent calls share one promise. It lazily imports `better-sqlite3` (load failure → `ConnectionError`), expands `~`, creates the parent directory (mode `0700`), opens with `new Database(path, { timeout: busyTimeoutMs })`, applies the PRAGMAs below, requires SQLite ≥ 3.37 (STRICT tables), runs the foreign-database guard and migrations, then sets the file to `0600` (not on Windows).

```sql
PRAGMA journal_mode = WAL;            -- must return 'wal' for a file DB, else ConnectionError
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA trusted_schema = OFF;
PRAGMA temp_store = MEMORY;
PRAGMA journal_size_limit = 67108864; -- 64 MiB
```

**`close()`** is idempotent: it waits for any in-flight `init()`, runs `PRAGMA optimize`, and closes. Afterwards every method rejects with `ConnectionError`.

**Concurrency.** In WAL mode readers and writers never block each other. Only one writer runs at a time. Multi-statement writes (`appendCheckpoint`, migrations) use `db.transaction(fn).immediate()` to take the write lock up front, avoiding `SQLITE_BUSY_SNAPSHOT`. Single-statement writes autocommit. Transactions are synchronous, so there is never an `await` inside one. A lock still held after `busy_timeout` rejects with `ConnectionError`; nothing is dropped silently.

## Git hook spool (`src/storage/spool.ts`)

The spool uses plain JSON files, not SQLite, and leaves the adapter contract unchanged. Each record is `<dbDir>/spool/<checkpointId>.json` containing `{ version: 1, thread?: Thread, checkpoint: Checkpoint }`, written atomically (temp file + rename) with mode `0600`, capped at 1000 files. Data is already redacted by `checkpoint-writer`.

**Hook path:** call `openStorage(cfg, { replaySpool: false })` with `busyTimeoutMs: 150` and append. On `ConnectionError` from either step, spool the record. If the spool is full or unwritable, still exit 0.

**Replay:** `openStorage(config, { replaySpool?: boolean })` returns `{ storage, spool }` and replays up to 500 records in `(createdAt, id)` order. For each, it creates the record's thread via `createThread` (atomic insert; `ConflictError` means it already exists and is never overwritten), then appends the checkpoint:

| Append result | Action |
| :--- | :--- |
| Success or `ConflictError` | Delete the file. |
| `NotFoundError` or invalid JSON | Move to `spool/failed/`. |
| `ConnectionError` | Stop; keep the remaining files. |

Checkpoint IDs are primary keys, so replay is idempotent and concurrent replayers need no file locks.

## Schema (migration 1)

```sql
PRAGMA application_id = 1464618823; -- 'WLOG'
CREATE TABLE threads (
  id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL,
  branch TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id),
  source TEXT NOT NULL, type TEXT NOT NULL, summary TEXT NOT NULL, next_step TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX threads_status_updated_idx ON threads (status, updated_at);
CREATE INDEX threads_project_status_idx ON threads (project, status, updated_at);
CREATE INDEX threads_branch_idx ON threads (branch) WHERE branch IS NOT NULL;
CREATE INDEX checkpoints_thread_created_idx ON checkpoints (thread_id, created_at DESC, id);
CREATE INDEX checkpoints_created_idx ON checkpoints (created_at DESC, id);
CREATE TRIGGER checkpoints_no_update BEFORE UPDATE ON checkpoints BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TRIGGER checkpoints_no_delete BEFORE DELETE ON checkpoints BEGIN SELECT RAISE(ABORT, 'append-only'); END;
```

Timestamps are `toISOString()` text, so lexicographic order is chronological. IDs come from the caller. Optional fields are stored as `NULL` and omitted from returned objects. Later changes are new numbered migrations: WL-06 adds nullable columns or tables; WL-07 may add `archived_at` with a partial index.

## Migrations

`MIGRATIONS: { version, name, sql }[]` lives in `sqlite/migrations.ts`; the version is stored in `PRAGMA user_version`. If it already equals the latest, return without locking. Otherwise `BEGIN IMMEDIATE`, re-read the version, apply each pending migration and bump `user_version`, then `COMMIT`; any failure rolls back fully. A newer schema raises `ConnectionError` ("upgrade WorkLog"). A database whose `application_id` is not WLOG is refused, unless it is empty with `user_version = 0` (a fresh file).

## Query mapping

Values are always bound with `?`; prepared statements are cached by SQL text. Validation moves to a shared `src/storage/validation.ts` used by both adapters: enum guards, limit/offset and timestamp checks, `nextThreadStatus`, and `compareIds` (code-unit order matching SQLite BINARY; replaces `localeCompare` in the memory adapter).

| Method | SQL |
| :--- | :--- |
| `upsertThread` | `INSERT … ON CONFLICT(id) DO UPDATE SET` all columns except `created_at`, `RETURNING *` |
| `createThread` | Plain `INSERT … RETURNING *`; primary-key conflict → `ConflictError` |
| `getThreadById` / `getCheckpointById` | `SELECT … WHERE id = ?`; `null` if no row |
| `listThreads` | `status IN (…)`, `project = ?`, `branch = ?`; `ORDER BY updated_at DESC, id ASC` (memory adapter adopts it) |
| `archiveFinishedThreads(before)` | `UPDATE threads SET status='archived' WHERE status='finished' AND updated_at < ?`; returns `changes` |
| `appendCheckpoint` | IMMEDIATE transaction: duplicate ID → `ConflictError`; missing thread → `NotFoundError`; `INSERT`; update thread `status`/`updated_at` only if `createdAt >= updated_at` |
| `listCheckpoints` | `thread_id = ?`, `source IN`, `type IN`, `created_at >= ? / <= ?`; `ORDER BY created_at {DESC\|ASC}, id ASC LIMIT ? OFFSET ?` (default 100, max 1000) |

An empty `source`/`type` array or `since > until` returns `[]` without a query. `ASC`/`DESC` comes from a fixed set, never from input.

## Error mapping (`sqlite/errors.ts`)

Match the extended `SqliteError.code` first, then the primary code. Keep `cause`; never put user data or the DB path in messages.

| SQLite code | Domain error |
| :--- | :--- |
| `CONSTRAINT_PRIMARYKEY`, `CONSTRAINT_UNIQUE` | `ConflictError` |
| `CONSTRAINT_FOREIGNKEY` | `NotFoundError` |
| `CONSTRAINT_CHECK`, `_NOTNULL`, `_DATATYPE` | `ValidationError` |
| `CONSTRAINT_TRIGGER` and other `CONSTRAINT_*` | `StorageError` |
| `BUSY*`, `LOCKED*`, `CANTOPEN*`, `READONLY*`, `NOTADB`; driver load or `fs` `EACCES`/`EROFS`/`ENOTDIR` | `ConnectionError` |
| `CORRUPT*`, `IOERR*`, `FULL`, `NOMEM`, anything else | `StorageError` |
| An existing `StorageError` | Unchanged |

## Tests and Definition of Done

- **Contract:** WL-04 suite passes for memory, SQLite `:memory:`, and a temp file, plus new cases for `listThreads` order and mixed-case ID ties.
- **Connection:** WAL and PRAGMA values verified; default directory auto-created; `init()`/`close()` idempotent; bad config → `ValidationError`.
- **Migrations:** idempotent; a failing migration rolls back; newer or foreign DB rejected; 4 concurrent first `init()`s succeed.
- **Errors:** every mapping row via synthetic `SqliteError`; real PK/FK/trigger/BUSY errors; `EXPLAIN QUERY PLAN` shows no full `checkpoints` scan.
- **Concurrency (`tsx` workers):** 8 writers × 250 appends plus 2 readers → 2000 rows and `integrity_check` ok; hook write p95 < 200 ms under contention.
- **Spool:** atomic writes and file modes; 1000-file cap; ordered, idempotent, non-overwriting replay; quarantine; stop on `ConnectionError`; 3 concurrent replayers produce no duplicates.
- **Performance and isolation:** p95 < 50 ms per operation on 20k checkpoints; cold open < 50 ms; only `src/storage/sqlite/**` imports a SQLite driver.
- **Gates:** `npm run typecheck` and `npm test` pass on Windows and POSIX, Node 22 and 24; no `any` or type assertions; no driver types in public exports.

## Implementation order

1. `package.json`: engines and dependencies; confirm the prebuilt binary loads.
2. `src/storage/validation.ts`; refactor `memory-adapter.ts` to use it; extend `__tests__/contract.ts`.
3. `types.ts`: `dbPath` optional, add `busyTimeoutMs`.
4. `src/storage/sqlite/`: `errors.ts`, `paths.ts`, `driver.ts`, `migrations.ts`, `connection.ts`, `rows.ts`, `queries.ts`.
5. `sqlite/sqlite-adapter.ts`; wire the contract suite.
6. `factory.ts` (return the SQLite adapter), `factory.test.ts`, `index.ts`.
7. `spool.ts` and `open.ts` (`openStorage`), exported from `index.ts`.
8. Tests in `src/storage/__tests__/`: `sqlite-{adapter,connection,migrations,errors,concurrency,performance}.test.ts`, `spool.test.ts`, `fixtures/concurrent-worker.ts`; plus `src/__tests__/architecture.test.ts`.
9. Run all gates on Windows and POSIX, then open the PR.
