# sqlite

The SQLite version of storage. Your data lives in `~/.worklog/log.db`. This is the only folder allowed to use SQLite directly.

## Opening

When several processes open a brand-new database at the same moment, SQLite can return `SQLITE_BUSY` immediately while switching the file into WAL mode instead of waiting for `busy_timeout`. `openDatabase` checks `journal_mode` before requesting WAL and retries busy errors until the configured timeout expires.

## Migrations

A migration is one numbered change to the database structure.

- When WorkLog opens, it applies any migrations the database doesn't have yet.
- Never edit an old migration. Add a new one.
- WorkLog refuses to open a database file that isn't its own.
- Migration 2 rebuilds the tables for the thread model. It turns foreign keys off while copying, then checks that nothing points at a missing row.

## Query plans

Lookups must use indexes so they stay fast as data grows. Sorting oldest-first may add a small extra sort for notes with identical timestamps. That's expected.

**Rules**
- Never `await` in the middle of a database transaction.
- Closing the database must never fail after a successful save.
- Restrict `~/.worklog` to `0o700` and `log.db` + `-wal`/`-shm` sidecars to `0o600` on POSIX; keep the prepared-statement cache bounded.
