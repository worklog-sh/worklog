# sqlite

The SQLite version of storage. Your data lives in `~/.worklog/log.db`. This is the only folder allowed to use SQLite directly.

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
