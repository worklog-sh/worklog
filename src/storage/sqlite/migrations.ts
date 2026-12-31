import { ConnectionError, StorageError, ValidationError } from '../errors.js';
import { normalizeProjectKey, projectDisplayName } from '../project-key.js';
import type { Database } from './driver.js';

export type Migration = {
  /** 1-based and contiguous. */
  readonly version: number;
  /** snake_case, for diagnostics only. */
  readonly name: string;
  /** Runs with foreign keys off (needed to rebuild referenced tables); checked before commit. */
  readonly foreignKeysOff?: boolean;
  /** Runs inside the migration transaction. Must be deterministic. */
  up(db: Database): void;
};

/** 0x574C4F47 = 'WLOG'; identifies a WorkLog database file. */
export const WORKLOG_APPLICATION_ID = 1464618823;

/** Project used for legacy rows whose name has no letters or digits. */
export const LEGACY_PROJECT_KEY = 'legacy-project';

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

const V2_PROJECTS_SQL = `
CREATE TABLE projects (
  id            TEXT NOT NULL PRIMARY KEY,
  display_name  TEXT NOT NULL,
  remote_url    TEXT,
  created_at    TEXT NOT NULL
) STRICT;

CREATE TABLE project_aliases (
  alias       TEXT NOT NULL PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  created_at  TEXT NOT NULL
) STRICT;

CREATE TEMP TABLE _project_map (raw TEXT NOT NULL PRIMARY KEY, project_id TEXT NOT NULL);
`;

const V2_REBUILD_SQL = `
DROP TRIGGER checkpoints_no_update;
DROP TRIGGER checkpoints_no_delete;

CREATE TABLE threads_v2 (
  id                    TEXT NOT NULL PRIMARY KEY,
  project_id            TEXT NOT NULL REFERENCES projects (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  title                 TEXT NOT NULL,
  branch                TEXT,
  status                TEXT NOT NULL CHECK (status IN ('in_progress', 'blocked', 'completed')),
  latest_checkpoint_id  TEXT,
  latest_summary        TEXT,
  latest_next_step      TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  completed_at          TEXT,
  archived_at           TEXT,
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK (archived_at IS NULL OR status = 'completed')
) STRICT;

CREATE TABLE checkpoints_v2 (
  id          TEXT NOT NULL PRIMARY KEY,
  thread_id   TEXT NOT NULL REFERENCES threads (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  source      TEXT NOT NULL CHECK (source IN ('git', 'agent', 'manual')),
  type        TEXT NOT NULL
              CHECK (type IN ('start', 'progress', 'blocked', 'decision', 'handoff', 'completed')),
  summary     TEXT NOT NULL,
  next_step   TEXT,
  created_at  TEXT NOT NULL
) STRICT;

INSERT INTO threads_v2 (
  id, project_id, title, branch, status, latest_checkpoint_id, latest_summary, latest_next_step,
  created_at, updated_at, completed_at, archived_at
)
SELECT
  t.id,
  m.project_id,
  t.title,
  t.branch,
  CASE t.status
    WHEN 'blocked' THEN 'blocked'
    WHEN 'finished' THEN 'completed'
    WHEN 'archived' THEN 'completed'
    ELSE 'in_progress'
  END,
  latest.id,
  latest.summary,
  CASE
    WHEN t.status IN ('finished', 'archived') THEN latest.next_step
    ELSE (
      SELECT c.next_step FROM checkpoints c
      WHERE c.thread_id = t.id AND c.next_step IS NOT NULL
      ORDER BY c.created_at DESC, c.id ASC LIMIT 1
    )
  END,
  t.created_at,
  t.updated_at,
  CASE WHEN t.status IN ('finished', 'archived') THEN t.updated_at END,
  CASE WHEN t.status = 'archived' THEN t.updated_at END
FROM threads t
JOIN temp._project_map m ON m.raw = t.project
LEFT JOIN checkpoints latest ON latest.id = (
  SELECT c.id FROM checkpoints c
  WHERE c.thread_id = t.id
  ORDER BY c.created_at DESC, c.id ASC LIMIT 1
);

INSERT INTO checkpoints_v2 (id, thread_id, source, type, summary, next_step, created_at)
SELECT id, thread_id, source, CASE type WHEN 'finished' THEN 'completed' ELSE type END,
       summary, next_step, created_at
FROM checkpoints;

DROP TABLE checkpoints;
DROP TABLE threads;
ALTER TABLE threads_v2 RENAME TO threads;
ALTER TABLE checkpoints_v2 RENAME TO checkpoints;
DROP TABLE temp._project_map;

CREATE INDEX threads_open_resolve_idx ON threads (project_id, branch, updated_at DESC, id)
  WHERE archived_at IS NULL AND status <> 'completed';
CREATE INDEX threads_status_updated_idx ON threads (status, updated_at DESC, id)
  WHERE archived_at IS NULL;
CREATE INDEX threads_project_updated_idx ON threads (project_id, updated_at DESC, id);
CREATE INDEX threads_archive_due_idx ON threads (status, completed_at) WHERE archived_at IS NULL;
CREATE INDEX project_aliases_project_idx ON project_aliases (project_id);
CREATE INDEX checkpoints_thread_created_idx ON checkpoints (thread_id, created_at DESC, id);
CREATE INDEX checkpoints_created_idx ON checkpoints (created_at DESC, id);

CREATE TRIGGER checkpoints_no_update BEFORE UPDATE ON checkpoints
BEGIN SELECT RAISE(ABORT, 'checkpoints are append-only'); END;

CREATE TRIGGER checkpoints_no_delete BEFORE DELETE ON checkpoints
BEGIN SELECT RAISE(ABORT, 'checkpoints are append-only'); END;
`;

const legacyProjectKey = (raw: string): string => {
  try {
    return normalizeProjectKey(raw);
  } catch (error) {
    if (error instanceof ValidationError) {
      return LEGACY_PROJECT_KEY;
    }
    throw error;
  }
};

/** v1 → v2: normalized projects, in_progress|blocked|completed statuses, denormalized latest fields. */
export const migrateToThreadModel = (db: Database): void => {
  db.exec(V2_PROJECTS_SQL);
  const legacyProjects = db
    .prepare(
      'SELECT project, MIN(created_at) AS first_seen FROM threads GROUP BY project ORDER BY first_seen, project',
    )
    .all();
  const insertProject = db.prepare(
    'INSERT OR IGNORE INTO projects (id, display_name, remote_url, created_at) VALUES (?, ?, NULL, ?)',
  );
  const insertMapping = db.prepare('INSERT INTO temp._project_map (raw, project_id) VALUES (?, ?)');

  for (const row of legacyProjects) {
    if (
      typeof row !== 'object' || row === null ||
      !('project' in row) || typeof row.project !== 'string' ||
      !('first_seen' in row) || typeof row.first_seen !== 'string'
    ) {
      throw new StorageError('Stored thread row is malformed.');
    }
    const key = legacyProjectKey(row.project);
    const displayName = projectDisplayName(row.project, key);
    insertProject.run(key, displayName, row.first_seen);
    insertMapping.run(row.project, key);
  }

  db.exec(V2_REBUILD_SQL);
};

const V3_MIGRATION_SQL = `
DROP TRIGGER checkpoints_no_update;
DROP TRIGGER checkpoints_no_delete;

CREATE TABLE projects_v3 (
  id                TEXT NOT NULL PRIMARY KEY,
  display_name      TEXT NOT NULL,
  remote_url        TEXT,
  active_thread_id  TEXT REFERENCES threads (id) ON UPDATE RESTRICT ON DELETE SET NULL,
  created_at        TEXT NOT NULL
) STRICT;

CREATE TABLE threads_v3 (
  id                    TEXT NOT NULL PRIMARY KEY,
  project_id            TEXT NOT NULL REFERENCES projects (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  title                 TEXT NOT NULL,
  latest_branch         TEXT,
  status                TEXT NOT NULL CHECK (status IN ('in_progress', 'blocked', 'completed')),
  latest_checkpoint_id  TEXT,
  latest_summary        TEXT,
  latest_next_step      TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  completed_at          TEXT,
  archived_at           TEXT,
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK (archived_at IS NULL OR status = 'completed')
) STRICT;

CREATE TABLE checkpoints_v3 (
  id          TEXT NOT NULL PRIMARY KEY,
  thread_id   TEXT NOT NULL REFERENCES threads (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  source      TEXT NOT NULL CHECK (source IN ('git', 'agent', 'manual')),
  type        TEXT NOT NULL
              CHECK (type IN ('start', 'progress', 'blocked', 'decision', 'handoff', 'completed')),
  summary     TEXT NOT NULL,
  next_step   TEXT,
  branch      TEXT,
  created_at  TEXT NOT NULL
) STRICT;

INSERT INTO projects_v3 (id, display_name, remote_url, active_thread_id, created_at)
SELECT
  p.id,
  p.display_name,
  p.remote_url,
  (
    SELECT t.id FROM threads t
    WHERE t.project_id = p.id AND t.archived_at IS NULL AND t.status <> 'completed'
    ORDER BY t.updated_at DESC, t.id ASC LIMIT 1
  ),
  p.created_at
FROM projects p;

INSERT INTO threads_v3 (
  id, project_id, title, latest_branch, status, latest_checkpoint_id, latest_summary, latest_next_step,
  created_at, updated_at, completed_at, archived_at
)
SELECT
  id, project_id, title, branch, status, latest_checkpoint_id, latest_summary, latest_next_step,
  created_at, updated_at, completed_at, archived_at
FROM threads;

INSERT INTO checkpoints_v3 (id, thread_id, source, type, summary, next_step, branch, created_at)
SELECT id, thread_id, source, type, summary, next_step, NULL, created_at
FROM checkpoints;

DROP TABLE checkpoints;
DROP TABLE threads;
DROP TABLE projects;
ALTER TABLE projects_v3 RENAME TO projects;
ALTER TABLE threads_v3 RENAME TO threads;
ALTER TABLE checkpoints_v3 RENAME TO checkpoints;

CREATE INDEX threads_open_project_idx ON threads (project_id, updated_at DESC, id)
  WHERE archived_at IS NULL AND status <> 'completed';
CREATE INDEX threads_status_updated_idx ON threads (status, updated_at DESC, id)
  WHERE archived_at IS NULL;
CREATE INDEX threads_project_updated_idx ON threads (project_id, updated_at DESC, id);
CREATE INDEX threads_archive_due_idx ON threads (status, completed_at) WHERE archived_at IS NULL;
CREATE INDEX checkpoints_thread_created_idx ON checkpoints (thread_id, created_at DESC, id);
CREATE INDEX checkpoints_created_idx ON checkpoints (created_at DESC, id);

CREATE TRIGGER checkpoints_no_update BEFORE UPDATE ON checkpoints
BEGIN SELECT RAISE(ABORT, 'checkpoints are append-only'); END;

CREATE TRIGGER checkpoints_no_delete BEFORE DELETE ON checkpoints
BEGIN SELECT RAISE(ABORT, 'checkpoints are append-only'); END;
`;

const V4_SYNC_SQL = `
CREATE TABLE sync_state (
  server_url        TEXT NOT NULL PRIMARY KEY,
  last_pull_cursor  INTEGER NOT NULL DEFAULT 0 CHECK (last_pull_cursor >= 0),
  last_synced_at    TEXT
) STRICT;

CREATE TABLE sync_pushed_checkpoints (
  server_url     TEXT NOT NULL,
  checkpoint_id  TEXT NOT NULL,
  pushed_at      TEXT NOT NULL,
  PRIMARY KEY (server_url, checkpoint_id)
) STRICT;
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial_schema', up: (db) => db.exec(INITIAL_SCHEMA_SQL) },
  { version: 2, name: 'thread_checkpoint_model', foreignKeysOff: true, up: migrateToThreadModel },
  { version: 3, name: 'active_thread_and_checkpoint_branch', foreignKeysOff: true, up: (db) => db.exec(V3_MIGRATION_SQL) },
  { version: 4, name: 'sync_state_tables', up: (db) => db.exec(V4_SYNC_SQL) },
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
  // One snapshot, so a concurrent first-time migration can't make a fresh database look foreign.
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

const assertForeignKeys = (db: Database): void => {
  const violations = db.pragma('foreign_key_check');
  if (Array.isArray(violations) && violations.length > 0) {
    throw new StorageError('A storage migration left dangling references.');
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
        migration.up(db);
        if (migration.foreignKeysOff === true) {
          assertForeignKeys(db);
        }
        db.pragma(`user_version = ${migration.version}`);
      }
    }
  });

  // foreign_keys can only change outside a transaction.
  const foreignKeysOff = migrations.some(
    (migration) => migration.version > current && migration.foreignKeysOff === true,
  );
  const foreignKeysWereOn = readIntegerPragma(db, 'foreign_keys') === 1;
  if (foreignKeysOff) {
    db.pragma('foreign_keys = OFF');
  }
  try {
    migrate.immediate();
  } finally {
    if (foreignKeysOff && foreignKeysWereOn) {
      db.pragma('foreign_keys = ON');
    }
  }
};
