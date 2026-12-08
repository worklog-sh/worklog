# sqlite

The SQLite adapter (better-sqlite3). This is the only folder allowed to import the driver.

- `driver.ts` ? lazy driver load with a Node version check.
- `connection.ts` ? opens the file and applies PRAGMAs (WAL, `synchronous = NORMAL`, foreign keys).
- `paths.ts` ? resolves the path and sets 0700/0600 permissions.
- `migrations.ts` ? schema versioning; see [Migrations](#migrations).
- `queries.ts`, `rows.ts` ? SQL builders and row mapping.
- `errors.ts` ? maps SQLite and filesystem errors to `StorageError` subclasses.
- `sqlite-adapter.ts` ? the `StorageAdapter` implementation.

## Migrations

- Each `Migration` is one numbered schema step, stored in `PRAGMA user_version`.
- `init()` runs every step newer than the file's version in one transaction, so concurrent first opens are safe.
- Never edit a released migration; append a new one.
- `application_id` marks the file as WorkLog's; non-empty files without it are rejected.

## Query plans

- Adapter queries must not scan the `checkpoints` table or need a full sort.
- Ascending order may add `USE TEMP B-TREE FOR LAST TERM OF ORDER BY`. That sort only reorders rows with equal timestamps, to keep the ID-ascending tie-break.

## Rules

- Never `await` inside a transaction.
- `close()` must not throw after a successful write.
