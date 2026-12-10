import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConflictError,
  ConnectionError,
  NotFoundError,
  StorageError,
  ValidationError,
} from '../errors.js';
import { translateSqliteError } from '../sqlite/errors.js';
import { buildCheckpointQuery } from '../sqlite/queries.js';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import type { CheckpointFilter } from '../types.js';
import { checkpointCommand, makeTempDir, newThread, openRaw, removeDir, seedThread } from './sqlite-helpers.js';

const sqliteError = (code: string): Error => new Database.SqliteError(`synthetic ${code}`, code);

describe('SQLite error translation', () => {
  it.each([
    ['SQLITE_CONSTRAINT_PRIMARYKEY', ConflictError],
    ['SQLITE_CONSTRAINT_UNIQUE', ConflictError],
    ['SQLITE_CONSTRAINT_FOREIGNKEY', NotFoundError],
    ['SQLITE_CONSTRAINT_NOTNULL', ValidationError],
    ['SQLITE_CONSTRAINT_CHECK', ValidationError],
    ['SQLITE_CONSTRAINT_DATATYPE', ValidationError],
    ['SQLITE_BUSY', ConnectionError],
    ['SQLITE_BUSY_SNAPSHOT', ConnectionError],
    ['SQLITE_LOCKED', ConnectionError],
    ['SQLITE_CANTOPEN', ConnectionError],
    ['SQLITE_READONLY', ConnectionError],
    ['SQLITE_NOTADB', ConnectionError],
  ])('maps %s to %s', (code, expected) => {
    const translated = translateSqliteError(sqliteError(code));

    expect(translated).toBeInstanceOf(expected);
    expect(translated.cause).toBeInstanceOf(Database.SqliteError);
  });

  it.each(['EACCES', 'EROFS', 'ENOTDIR', 'EPERM'])('maps filesystem error %s to ConnectionError', (code) => {
    expect(translateSqliteError(Object.assign(new Error(code), { code }))).toBeInstanceOf(ConnectionError);
  });

  it.each([
    'SQLITE_CORRUPT',
    'SQLITE_CORRUPT_INDEX',
    'SQLITE_IOERR_SHORT_READ',
    'SQLITE_FULL',
    'SQLITE_NOMEM',
    'SQLITE_CONSTRAINT_TRIGGER',
    'SQLITE_CONSTRAINT_COMMITHOOK',
    'SQLITE_MISUSE',
  ])(
    'maps %s to a generic StorageError',
    (code) => {
      const translated = translateSqliteError(sqliteError(code));

      expect(translated.constructor).toBe(StorageError);
      expect(translated.code).toBe('STORAGE_ERROR');
    },
  );

  it('passes StorageErrors through and wraps unknown values', () => {
    const original = new NotFoundError('missing');
    expect(translateSqliteError(original)).toBe(original);
    expect(translateSqliteError('boom')).toBeInstanceOf(StorageError);
  });
});

describe('SQLite adapter errors', () => {
  let directory: string;
  let dbPath: string;
  let adapter: SqliteStorageAdapter;

  beforeEach(async () => {
    directory = makeTempDir();
    dbPath = path.join(directory, 'log.db');
    adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath, busyTimeoutMs: 50 });
    await adapter.init();
    await seedThread(adapter, 'thread-1');
    await adapter.recordCheckpoint(checkpointCommand('cp-1', 'thread-1'));
  });

  afterEach(async () => {
    await adapter.close();
    removeDir(directory);
  });

  it('enforces append-only checkpoints and foreign keys at the database level', () => {
    const raw = openRaw(dbPath);
    raw.pragma('foreign_keys = ON');
    try {
      expect(() => raw.prepare("UPDATE checkpoints SET summary = 'changed'").run()).toThrow(
        /append-only/,
      );
      expect(() => raw.prepare('DELETE FROM checkpoints').run()).toThrow(/append-only/);
      expect(() =>
        raw
          .prepare(
            "INSERT INTO checkpoints VALUES ('cp-2', 'missing', 'git', 'start', 's', NULL, NULL, '2025-01-01T00:00:00.000Z')",
          )
          .run(),
      ).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));
    } finally {
      raw.close();
    }
  });

  it('maps a duplicate thread ID to ConflictError', async () => {
    const error = await adapter.createThread(newThread('thread-1')).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictError);
  });

  it('rolls back the project, thread, and checkpoint when a write fails after the checkpoint insert', async () => {
    const raw = openRaw(dbPath);
    raw.exec("CREATE TRIGGER inject_failure AFTER INSERT ON checkpoints BEGIN SELECT RAISE(ABORT, 'injected'); END");
    try {
      await expect(
        adapter.recordCheckpoint({
          checkpoint: { id: 'cp-injected', source: 'git', type: 'progress', summary: 'x', createdAt: '2025-01-03T00:00:00.000Z' },
          target: {
            kind: 'resolve',
            project: { key: 'injected', displayName: 'injected' },
            newThread: { id: 'thread-injected', title: 'x' },
          },
        }),
      ).rejects.toBeInstanceOf(StorageError);
    } finally {
      raw.exec('DROP TRIGGER inject_failure');
      raw.close();
    }

    expect(await adapter.findProject('injected')).toBeNull();
    expect(await adapter.getThreadById('thread-injected')).toBeNull();
    expect(await adapter.getCheckpointById('cp-injected')).toBeNull();
  });

  it('maps a held write lock to ConnectionError after the busy timeout', async () => {
    const raw = openRaw(dbPath);
    raw.exec('BEGIN IMMEDIATE');
    try {
      await expect(
        adapter.recordCheckpoint(checkpointCommand('cp-locked', 'thread-1', { createdAt: '2025-01-03T00:00:00.000Z' })),
      ).rejects.toBeInstanceOf(ConnectionError);
    } finally {
      raw.exec('ROLLBACK');
      raw.close();
    }
    expect(await adapter.getCheckpointById('cp-locked')).toBeNull();
  });

  it('maps a non-SQLite file to ConnectionError', async () => {
    const garbage = path.join(directory, 'garbage.db');
    const fs = await import('node:fs');
    fs.writeFileSync(garbage, 'this is definitely not a sqlite database file, just plain text'.repeat(20));

    await expect(new SqliteStorageAdapter({ type: 'sqlite', dbPath: garbage }).init()).rejects.toBeInstanceOf(
      ConnectionError,
    );
  });

  it('never plans a full checkpoints table scan for adapter queries', () => {
    const raw = openRaw(dbPath, { readonly: true });
    try {
      const filters: CheckpointFilter[] = [
        {},
        { threadId: 'thread-1' },
        { threadId: 'thread-1', order: 'asc' },
        { since: '2025-01-01T00:00:00.000Z', until: '2025-02-01T00:00:00.000Z' },
        { source: ['git', 'agent'], type: 'progress' },
      ];
      for (const filter of filters) {
        const query = buildCheckpointQuery(filter, { limit: 50, offset: 0 });
        expect(query).not.toBeNull();
        const details = raw
          .prepare(`EXPLAIN QUERY PLAN ${query?.sql ?? ''}`)
          .all(...(query?.params ?? []))
          .map((row) => (typeof row === 'object' && row !== null && 'detail' in row ? String(row.detail) : ''));
        expect(details, JSON.stringify(filter)).not.toContain('SCAN checkpoints');
        // Ascending order may add a tie-only sort; see src/storage/sqlite/README.md#query-plans.
        expect(details.join('\n'), JSON.stringify(filter)).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/);
      }
    } finally {
      raw.close();
    }
  });

  it('uses the indexes for hot queries', () => {
    const raw = openRaw(dbPath, { readonly: true });
    try {
      const plan = (sql: string): string =>
        raw
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all()
          .map((row) => (typeof row === 'object' && row !== null && 'detail' in row ? String(row.detail) : ''))
          .join('\n');

      expect(
        plan("SELECT * FROM checkpoints WHERE thread_id = 'x' ORDER BY created_at DESC, id LIMIT 10"),
      ).toContain('checkpoints_thread_created_idx');
      expect(
        plan(
          "SELECT * FROM threads WHERE project_id = 'worklog' AND archived_at IS NULL " +
            "AND status <> 'completed' ORDER BY updated_at DESC, id ASC LIMIT 1",
        ),
      ).toMatch(/threads_(open_project|project_updated)_idx/);
      expect(
        plan("SELECT * FROM threads WHERE project_id = 'worklog' ORDER BY updated_at DESC, id LIMIT 10"),
      ).toContain('threads_project_updated_idx');
      expect(
        plan(
          "UPDATE threads SET archived_at = 'x' WHERE status = 'completed' AND archived_at IS NULL " +
            "AND completed_at < '2025-01-01T00:00:00.000Z'",
        ),
      ).toContain('threads_archive_due_idx');
    } finally {
      raw.close();
    }
  });
});
