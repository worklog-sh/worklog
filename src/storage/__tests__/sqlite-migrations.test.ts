import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConnectionError } from '../errors.js';
import { openDatabase } from '../sqlite/connection.js';
import { loadDriver } from '../sqlite/driver.js';
import { MIGRATIONS, WORKLOG_APPLICATION_ID, type Migration } from '../sqlite/migrations.js';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import { checkpoint, makeTempDir, openRaw, removeDir, thread } from './sqlite-helpers.js';

const objectNames = (dbPath: string): string[] => {
  const db = openRaw(dbPath, { readonly: true });
  try {
    return db
      .prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
      .pluck()
      .all()
      .filter((name): name is string => typeof name === 'string');
  } finally {
    db.close();
  }
};

describe('SQLite migrations', () => {
  let directory: string;
  let dbPath: string;

  beforeEach(() => {
    directory = makeTempDir();
    dbPath = path.join(directory, 'log.db');
  });

  afterEach(() => {
    removeDir(directory);
  });

  it('creates the version 1 schema and stamps the database', async () => {
    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    await adapter.close();

    const db = openRaw(dbPath, { readonly: true });
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.pragma('application_id', { simple: true })).toBe(WORKLOG_APPLICATION_ID);
    db.close();
    expect(objectNames(dbPath)).toEqual([
      'checkpoints',
      'checkpoints_created_idx',
      'checkpoints_no_delete',
      'checkpoints_no_update',
      'checkpoints_thread_created_idx',
      'threads',
      'threads_branch_idx',
      'threads_project_status_idx',
      'threads_status_updated_idx',
    ]);
  });

  it('is idempotent across reopen and preserves data', async () => {
    const first = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await first.init();
    await first.upsertThread(thread('kept'));
    await first.appendCheckpoint(checkpoint('kept-cp', 'kept'));
    await first.close();

    const second = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await second.init();
    expect(await second.getCheckpointById('kept-cp')).toMatchObject({ id: 'kept-cp' });
    await second.close();
  });

  it('applies only pending migrations, in order, on an existing database', async () => {
    const Driver = await loadDriver();
    openDatabase(Driver, { type: 'sqlite', dbPath }).close();

    const next: Migration = {
      version: MIGRATIONS.length + 1,
      name: 'add_thread_notes',
      sql: 'CREATE TABLE thread_notes (thread_id TEXT NOT NULL REFERENCES threads (id), body TEXT NOT NULL) STRICT;',
    };
    const db = openDatabase(Driver, { type: 'sqlite', dbPath }, [...MIGRATIONS, next]);
    expect(db.pragma('user_version', { simple: true })).toBe(next.version);
    db.close();
    expect(objectNames(dbPath)).toContain('thread_notes');
  });

  it('rolls back a failing migration atomically', async () => {
    const Driver = await loadDriver();
    openDatabase(Driver, { type: 'sqlite', dbPath }).close();

    const broken: Migration = {
      version: MIGRATIONS.length + 1,
      name: 'broken',
      sql: 'CREATE TABLE half_done (id TEXT) STRICT; SELECT * FROM missing_table;',
    };
    expect(() => openDatabase(Driver, { type: 'sqlite', dbPath }, [...MIGRATIONS, broken])).toThrow();

    const db = openRaw(dbPath, { readonly: true });
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    db.close();
    expect(objectNames(dbPath)).not.toContain('half_done');
  });

  it('refuses databases created by a newer WorkLog', async () => {
    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    await adapter.close();

    const db = openRaw(dbPath);
    db.pragma(`user_version = ${MIGRATIONS.length + 1}`);
    db.close();

    await expect(new SqliteStorageAdapter({ type: 'sqlite', dbPath }).init()).rejects.toBeInstanceOf(
      ConnectionError,
    );
  });
});
