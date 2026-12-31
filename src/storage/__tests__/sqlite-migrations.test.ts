import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConnectionError } from '../errors.js';
import { openDatabase } from '../sqlite/connection.js';
import { loadDriver } from '../sqlite/driver.js';
import { MIGRATIONS, WORKLOG_APPLICATION_ID, type Migration } from '../sqlite/migrations.js';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import { checkpointCommand, makeTempDir, openRaw, removeDir, seedThread } from './sqlite-helpers.js';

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

const at = (day: number): string => `2025-01-${String(day).padStart(2, '0')}T00:00:00.000Z`;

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

  it('creates the latest schema and stamps the database', async () => {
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
      'project_aliases',
      'project_aliases_project_idx',
      'projects',
      'sync_pushed_checkpoints',
      'sync_state',
      'threads',
      'threads_archive_due_idx',
      'threads_open_project_idx',
      'threads_project_updated_idx',
      'threads_status_updated_idx',
    ]);
  });

  it('is idempotent across reopen and preserves data', async () => {
    const first = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await first.init();
    await seedThread(first, 'kept');
    await first.recordCheckpoint(checkpointCommand('kept-cp', 'kept'));
    await first.close();

    const second = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await second.init();
    expect(await second.getCheckpointById('kept-cp')).toMatchObject({ id: 'kept-cp' });
    await second.close();
  });

  it('migrates a WL-05 (v1) database to the thread model', async () => {
    const Driver = await loadDriver();
    const v1 = openDatabase(Driver, { type: 'sqlite', dbPath }, MIGRATIONS.slice(0, 1));
    const insertThread = v1.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)');
    const insertCheckpoint = v1.prepare('INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?, ?)');
    insertThread.run('t-active', ' WorkLog ', 'Active', 'active', 'main', at(1), at(3));
    insertThread.run('t-paused', 'git@github.com:org/WorkLog.git', 'Paused', 'paused', null, at(2), at(2));
    insertThread.run('t-blocked', '!!!', 'Blocked', 'blocked', null, at(1), at(1));
    insertThread.run('t-finished', 'worklog', 'Finished', 'finished', null, at(1), at(4));
    insertThread.run('t-archived', 'other', 'Archived', 'archived', null, at(1), at(5));
    insertCheckpoint.run('c1', 't-active', 'manual', 'start', 'first', 'next one', at(2));
    insertCheckpoint.run('c2', 't-active', 'agent', 'progress', 'second', null, at(3));
    insertCheckpoint.run('c3', 't-finished', 'git', 'finished', 'done', null, at(4));
    v1.close();

    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    try {
      expect((await adapter.listProjects()).map(({ id, displayName }) => [id, displayName])).toEqual([
        ['legacy-project', '!!!'],
        ['other', 'other'],
        ['worklog', 'WorkLog'],
      ]);
      await expect(adapter.getThreadById('t-active')).resolves.toEqual({
        id: 't-active',
        projectId: 'worklog',
        title: 'Active',
        latestBranch: 'main',
        status: 'in_progress',
        latestCheckpointId: 'c2',
        latestSummary: 'second',
        latestNextStep: 'next one',
        createdAt: at(1),
        updatedAt: at(3),
      });
      await expect(adapter.getThreadById('t-paused'))
        .resolves.toMatchObject({ projectId: 'worklog', status: 'in_progress' });
      await expect(adapter.getThreadById('t-blocked'))
        .resolves.toMatchObject({ projectId: 'legacy-project', status: 'blocked' });
      await expect(adapter.getThreadById('t-finished')).resolves.toMatchObject({
        status: 'completed',
        completedAt: at(4),
        latestCheckpointId: 'c3',
      });
      await expect(adapter.getThreadById('t-archived')).resolves.toMatchObject({
        status: 'completed',
        completedAt: at(5),
        archivedAt: at(5),
      });
      await expect(adapter.getCheckpointById('c3')).resolves.toMatchObject({ type: 'completed' });

      // One open thread per project now resolves instead of duplicating rows.
      const result = await adapter.recordCheckpoint({
        checkpoint: { id: 'c4', source: 'manual', type: 'progress', summary: 'after', createdAt: at(6) },
        target: {
          kind: 'resolve',
          project: { key: 'worklog', displayName: 'worklog' },
          newThread: { id: 'unused', title: 'unused' },
        },
      });
      expect(result.thread.id).toBe('t-active');
    } finally {
      await adapter.close();
    }

    const raw = openRaw(dbPath);
    try {
      expect(raw.pragma('foreign_key_check')).toEqual([]);
      expect(() => raw.prepare("UPDATE checkpoints SET summary = 'x'").run()).toThrow(/append-only/);
    } finally {
      raw.close();
    }
  });

  it('applies only pending migrations, in order, on an existing database', async () => {
    const Driver = await loadDriver();
    openDatabase(Driver, { type: 'sqlite', dbPath }).close();

    const next: Migration = {
      version: MIGRATIONS.length + 1,
      name: 'add_thread_notes',
      up: (db) => {
        db.exec('CREATE TABLE thread_notes (thread_id TEXT NOT NULL REFERENCES threads (id), body TEXT NOT NULL) STRICT;');
      },
    };
    const db = openDatabase(Driver, { type: 'sqlite', dbPath }, [...MIGRATIONS, next]);
    expect(db.pragma('user_version', { simple: true })).toBe(next.version);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
    expect(objectNames(dbPath)).toContain('thread_notes');
  });

  it('rolls back a failing migration atomically and restores foreign keys', async () => {
    const Driver = await loadDriver();
    openDatabase(Driver, { type: 'sqlite', dbPath }).close();

    const broken: Migration = {
      version: MIGRATIONS.length + 1,
      name: 'broken',
      foreignKeysOff: true,
      up: (db) => {
        db.exec('CREATE TABLE half_done (id TEXT) STRICT; SELECT * FROM missing_table;');
      },
    };
    expect(() => openDatabase(Driver, { type: 'sqlite', dbPath }, [...MIGRATIONS, broken])).toThrow();

    const db = openRaw(dbPath, { readonly: true });
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    db.close();
    expect(objectNames(dbPath)).not.toContain('half_done');
  });

  it('rejects a foreign-keys-off migration that leaves dangling references', async () => {
    const Driver = await loadDriver();
    openDatabase(Driver, { type: 'sqlite', dbPath }).close();

    const dangling: Migration = {
      version: MIGRATIONS.length + 1,
      name: 'dangling',
      foreignKeysOff: true,
      up: (db) => {
        db.exec(
          "INSERT INTO checkpoints VALUES ('orphan', 'missing', 'git', 'start', 's', NULL, NULL, '2025-01-01T00:00:00.000Z')",
        );
      },
    };
    expect(() => openDatabase(Driver, { type: 'sqlite', dbPath }, [...MIGRATIONS, dangling]))
      .toThrow(/dangling/);

    const db = openRaw(dbPath, { readonly: true });
    expect(db.prepare('SELECT count(*) AS n FROM checkpoints').get()).toEqual({ n: 0 });
    db.close();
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

  it('migrates a v2 database forward to v3 with active-thread backfill and checkpoint branch', async () => {
    const Driver = await loadDriver();
    const v2 = openDatabase(Driver, { type: 'sqlite', dbPath }, MIGRATIONS.slice(0, 2));
    v2.prepare('INSERT INTO projects (id, display_name, remote_url, created_at) VALUES (?, ?, NULL, ?)').run('alpha', 'Alpha', at(1));
    v2.prepare('INSERT INTO projects (id, display_name, remote_url, created_at) VALUES (?, ?, NULL, ?)').run('beta', 'Beta', at(1));
    v2.prepare(
      'INSERT INTO threads (id, project_id, title, branch, status, latest_checkpoint_id, latest_summary, latest_next_step, created_at, updated_at, completed_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('t-old', 'alpha', 'Older task', 'feat/old', 'in_progress', 'c1', 'old', null, at(1), at(2), null, null);
    v2.prepare(
      'INSERT INTO threads (id, project_id, title, branch, status, latest_checkpoint_id, latest_summary, latest_next_step, created_at, updated_at, completed_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('t-new', 'alpha', 'Newest task', 'feat/new', 'blocked', 'c2', 'new', 'unblock', at(1), at(4), null, null);
    v2.prepare(
      'INSERT INTO threads (id, project_id, title, branch, status, latest_checkpoint_id, latest_summary, latest_next_step, created_at, updated_at, completed_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('t-done', 'beta', 'Done task', 'main', 'completed', 'c3', 'done', null, at(1), at(3), at(3), null);
    v2.prepare('INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?, ?)').run('c1', 't-old', 'manual', 'start', 'old', null, at(2));
    v2.prepare('INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?, ?)').run('c2', 't-new', 'agent', 'blocked', 'new', 'unblock', at(4));
    v2.prepare('INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?, ?)').run('c3', 't-done', 'git', 'completed', 'done', null, at(3));
    v2.close();

    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    try {
      expect((await adapter.findProject('alpha'))?.activeThreadId).toBe('t-new');
      expect((await adapter.findProject('beta'))?.activeThreadId).toBeNull();
      expect(await adapter.getActiveThread('alpha')).toMatchObject({ id: 't-new', latestBranch: 'feat/new' });
      expect(await adapter.getCheckpointById('c2')).toMatchObject({ id: 'c2', summary: 'new' });
      expect((await adapter.getCheckpointById('c2'))?.branch).toBeUndefined();
    } finally {
      await adapter.close();
    }

    // Re-opening is idempotent.
    const reopened = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await reopened.init();
    expect((await reopened.findProject('alpha'))?.activeThreadId).toBe('t-new');
    await reopened.close();
  });

  it('migrates a v3 database forward to v4 with STRICT sync tables and preserved data', async () => {
    const Driver = await loadDriver();
    const v3 = openDatabase(Driver, { type: 'sqlite', dbPath }, MIGRATIONS.slice(0, 3));
    v3.prepare('INSERT INTO projects (id, display_name, remote_url, active_thread_id, created_at) VALUES (?, ?, NULL, NULL, ?)').run('alpha', 'Alpha', at(1));
    v3.prepare(
      'INSERT INTO threads (id, project_id, title, latest_branch, status, latest_checkpoint_id, latest_summary, latest_next_step, created_at, updated_at, completed_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('t-1', 'alpha', 'Existing', 'main', 'in_progress', 'c-1', 'kept', null, at(1), at(2), null, null);
    v3.prepare('INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('c-1', 't-1', 'manual', 'progress', 'kept', null, 'main', at(2));
    v3.close();

    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    try {
      expect((await adapter.getThreadById('t-1'))?.title).toBe('Existing');
      expect(await adapter.getSyncCursor('https://sync.example.test')).toEqual({ lastPullCursor: 0 });
      expect((await adapter.listUnsyncedCheckpoints('https://sync.example.test', 10)).map((c) => c.id)).toEqual(['c-1']);
    } finally {
      await adapter.close();
    }

    const raw = openRaw(dbPath, { readonly: true });
    try {
      const strictRows = raw
        .prepare("SELECT name, sql FROM sqlite_schema WHERE name IN ('sync_state', 'sync_pushed_checkpoints') ORDER BY name")
        .all() as Array<{ name: string; sql: string }>;
      expect(strictRows).toHaveLength(2);
      for (const row of strictRows) {
        expect(row.sql).toContain('STRICT');
      }
    } finally {
      raw.close();
    }

    const reopened = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await reopened.init();
    await reopened.close();
  });
});
