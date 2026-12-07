/**
 * Database schema versioning.
 *
 * Each Migration is one numbered schema step. On init(), the adapter reads the file's
 * PRAGMA user_version, runs every step newer than it inside one transaction, and stamps the
 * new version. A fresh install runs step 1 (create tables); an existing user's database
 * only runs the steps added since their last upgrade, so data is never lost.
 * To change the schema later (e.g. WL-06), append a new Migration; never edit old ones.
 */
import { ConnectionError, StorageError } from '../errors.js';
import type { Database } from './driver.js';

export type Migration = {
  /** 1-based and contiguous. */
  readonly version: number;
  /** snake_case, for diagnostics only. */
  readonly name: string;
  /** Executed with db.exec(); may contain several statements. Must be deterministic. */
  readonly sql: string;
};

/** 0x574C4F47 = 'WLOG'; identifies a WorkLog database file. */
export const WORKLOG_APPLICATION_ID = 1464618823;

export const INITIAL_SCHEMA_SQL = `
PRAGMA application_id = ${WORKLOG_APPLICATION_ID};

CREATE TABLE threads (
  id          TEXT NOT NULL PRIMARY KEY,
  project     TEXT NOT NULL,
  title       TEXT NOT NULL,
  status      TEXT NOT NULL,
  branch      TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
) STRICT;

CREATE TABLE checkpoints (
  id          TEXT NOT NULL PRIMARY KEY,
  thread_id   TEXT NOT NULL REFERENCES threads (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  source      TEXT NOT NULL,
  type        TEXT NOT NULL,
  summary     TEXT NOT NULL,
  next_step   TEXT,
  created_at  TEXT NOT NULL
) STRICT;

CREATE INDEX threads_status_updated_idx ON threads (status, updated_at);
CREATE INDEX threads_project_status_idx ON threads (project, status, updated_at);
CREATE INDEX threads_branch_idx ON threads (branch) WHERE branch IS NOT NULL;
CREATE INDEX checkpoints_thread_created_idx ON checkpoints (thread_id, created_at DESC, id);
CREATE INDEX checkpoints_created_idx ON checkpoints (created_at DESC, id);

CREATE TRIGGER checkpoints_no_update BEFORE UPDATE ON checkpoints
BEGIN SELECT RAISE(ABORT, 'checkpoints are append-only'); END;

CREATE TRIGGER checkpoints_no_delete BEFORE DELETE ON checkpoints
BEGIN SELECT RAISE(ABORT, 'checkpoints are append-only'); END;
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial_schema', sql: INITIAL_SCHEMA_SQL },
];

export const readIntegerPragma = (db: Database, name: string): number => {
  const value = db.pragma(name, { simple: true });
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new StorageError(`PRAGMA ${name} returned an unexpected value.`);
  }
  return value;
};

export const latestSchemaVersion = (migrations: readonly Migration[]): number => {
  return migrations.length;
};

const assertContiguous = (migrations: readonly Migration[]): void => {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new StorageError('Storage migrations must be numbered contiguously from 1.');
    }
  });
};

const newerSchemaError = (): ConnectionError => {
  return new ConnectionError(
    'The WorkLog database was created by a newer version of WorkLog. Upgrade WorkLog to continue.',
  );
};

/** Refuses to write WorkLog tables into an unrelated SQLite file. */
export const assertWorkLogDatabase = (db: Database): void => {
  // One read transaction gives a consistent snapshot, so a concurrent first-time migration
  // cannot commit between the reads and make a fresh WorkLog database look foreign.
  const isWorkLogOrEmpty = db.transaction((): boolean => {
    const applicationId = readIntegerPragma(db, 'application_id');
    if (applicationId === WORKLOG_APPLICATION_ID) {
      return true;
    }
    const row: unknown = db.prepare('SELECT count(*) AS count FROM sqlite_schema').get();
    const isEmpty =
      typeof row === 'object' && row !== null && 'count' in row && row.count === 0;
    return applicationId === 0 && readIntegerPragma(db, 'user_version') === 0 && isEmpty;
  });

  if (!isWorkLogOrEmpty()) {
    throw new ConnectionError('The file at the configured path is not a WorkLog database.');
  }
};

/** Applies pending migrations atomically; safe to run concurrently from several processes. */
export const runMigrations = (db: Database, migrations: readonly Migration[]): void => {
  assertContiguous(migrations);
  const latest = latestSchemaVersion(migrations);

  const current = readIntegerPragma(db, 'user_version');
  if (current === latest) {
    return;
  }
  if (current > latest) {
    throw newerSchemaError();
  }

  const migrate = db.transaction(() => {
    const lockedVersion = readIntegerPragma(db, 'user_version');
    if (lockedVersion > latest) {
      throw newerSchemaError();
    }
    for (const migration of migrations) {
      if (migration.version > lockedVersion) {
        db.exec(migration.sql);
        db.pragma(`user_version = ${migration.version}`);
      }
    }
  });
  migrate.immediate();
};
