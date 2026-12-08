import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStorage } from '../open.js';
import { createCheckpointSpool } from '../spool.js';
import { openDatabase } from '../sqlite/connection.js';
import { loadDriver } from '../sqlite/driver.js';
import { MIGRATIONS } from '../sqlite/migrations.js';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import {
  makeTempDir,
  numberArrayField,
  numberField,
  openRaw,
  p95,
  removeDir,
  runWorker,
  seedThread,
  workerOutput,
  type WorkerResult,
} from './sqlite-helpers.js';

const WRITERS = 8;
const WRITES_PER_WRITER = 250;
const READERS = 2;
const READS_PER_READER = 200;
const HOOKS = 2;
const HOOK_WRITES = 25;
const HOOK_P95_BUDGET_MS = 200;
/** Hooks start once writers are active, after the process start-up burst. */
const HOOK_START_AFTER_ROWS = 200;
/** Paced writers model a busy CLI and MCP server (~60 writes/s each) rather than a saturated lock. */
const PACED_WRITERS = 2;
const PACED_WRITES = 150;
const PACED_PAUSE_MS = 5;

const countCheckpoints = (dbPath: string): number => {
  const db = openRaw(dbPath, { readonly: true });
  try {
    return Number(db.prepare('SELECT count(*) FROM checkpoints').pluck().get());
  } finally {
    db.close();
  }
};

const expectSuccess = (result: WorkerResult): unknown => {
  expect(result.exitCode, result.stderr).toBe(0);
  return workerOutput(result);
};

describe('SQLite multi-process concurrency', () => {
  let directory: string;
  let dbPath: string;

  beforeEach(() => {
    directory = makeTempDir();
    dbPath = path.join(directory, 'log.db');
  });

  afterEach(() => {
    removeDir(directory);
  });

  const seedSharedThread = async (): Promise<void> => {
    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    await seedThread(adapter, 'shared');
    await adapter.close();
  };

  it('initializes a fresh database from several processes at once', async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => runWorker(['init', dbPath])));

    for (const result of results) {
      expect(expectSuccess(result)).toEqual({ initialized: true });
    }
    const db = openRaw(dbPath, { readonly: true });
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      db.close();
    }
  }, 60_000);

  it('upgrades a WL-05 (v1) database exactly once when several processes open it at once', async () => {
    const v1 = openDatabase(await loadDriver(), { type: 'sqlite', dbPath }, MIGRATIONS.slice(0, 1));
    v1.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('t-legacy', 'WorkLog', 'Legacy', 'finished', null, '2025-01-01T00:00:00.000Z', '2025-01-02T00:00:00.000Z');
    v1.prepare('INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('c-legacy', 't-legacy', 'git', 'finished', 'done', null, '2025-01-02T00:00:00.000Z');
    v1.close();

    const results = await Promise.all(Array.from({ length: 4 }, () => runWorker(['init', dbPath])));
    for (const result of results) {
      expect(expectSuccess(result)).toEqual({ initialized: true });
    }

    const db = openRaw(dbPath, { readonly: true });
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.prepare('SELECT id, project_id, status FROM threads').all())
        .toEqual([{ id: 't-legacy', project_id: 'worklog', status: 'completed' }]);
      expect(db.prepare('SELECT count(*) AS n FROM checkpoints').get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  }, 60_000);

  it(
    `never drops checkpoints with ${WRITERS} writers, ${READERS} readers and Git hooks running at once`,
    async () => {
      await seedSharedThread();

      const results = await Promise.all([
        ...Array.from({ length: WRITERS }, (_, index) =>
          runWorker(['write', dbPath, `w${index}`, String(WRITES_PER_WRITER)]),
        ),
        ...Array.from({ length: READERS }, (_, index) =>
          runWorker(['read', dbPath, `r${index}`, String(READS_PER_READER)]),
        ),
        ...Array.from({ length: HOOKS }, (_, index) =>
          runWorker(['hook', dbPath, `h${index}`, String(HOOK_WRITES), String(HOOK_START_AFTER_ROWS)]),
        ),
      ]);

      const outputs = results.map(expectSuccess);
      const hookOutputs = outputs.slice(WRITERS + READERS);
      for (const output of outputs.slice(0, WRITERS)) {
        expect(output).toEqual({ written: WRITES_PER_WRITER });
      }
      for (const output of outputs.slice(WRITERS, WRITERS + READERS)) {
        expect(numberField(output, 'reads')).toBe(READS_PER_READER);
      }
      for (const output of hookOutputs) {
        expect(numberArrayField(output, 'durations')).toHaveLength(HOOK_WRITES);
      }

      const { storage } = await openStorage({ type: 'sqlite', dbPath });
      await storage.close();
      expect(countCheckpoints(dbPath)).toBe(WRITERS * WRITES_PER_WRITER + HOOKS * HOOK_WRITES);

      const db = openRaw(dbPath, { readonly: true });
      try {
        expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
      } finally {
        db.close();
      }
    },
    180_000,
  );

  it(`keeps Git hook writes under ${HOOK_P95_BUDGET_MS}ms p95 while other processes write`, async () => {
    await seedSharedThread();

    const results = await Promise.all([
      ...Array.from({ length: PACED_WRITERS }, (_, index) =>
        runWorker(['write', dbPath, `p${index}`, String(PACED_WRITES), String(PACED_PAUSE_MS)]),
      ),
      ...Array.from({ length: HOOKS }, (_, index) =>
        runWorker(['hook', dbPath, `h${index}`, String(HOOK_WRITES), '50']),
      ),
    ]);

    const outputs = results.map(expectSuccess);
    const durations = outputs
      .slice(PACED_WRITERS)
      .flatMap((output) => numberArrayField(output, 'durations'));
    expect(durations).toHaveLength(HOOKS * HOOK_WRITES);
    expect(p95(durations)).toBeLessThan(HOOK_P95_BUDGET_MS);

    const { storage } = await openStorage({ type: 'sqlite', dbPath });
    await storage.close();
    expect(countCheckpoints(dbPath)).toBe(PACED_WRITERS * PACED_WRITES + HOOKS * HOOK_WRITES);
  }, 120_000);

  it('lets readers proceed while another connection holds the write lock', async () => {
    await seedSharedThread();
    const writer = openRaw(dbPath);
    writer.exec('BEGIN IMMEDIATE');
    writer.exec("UPDATE threads SET title = 'uncommitted' WHERE id = 'shared'");
    const reader = new SqliteStorageAdapter({ type: 'sqlite', dbPath, busyTimeoutMs: 0 });
    try {
      await reader.init();
      expect(await reader.getThreadById('shared')).toMatchObject({ title: 'Thread shared' });
    } finally {
      writer.exec('ROLLBACK');
      writer.close();
      await reader.close();
    }
  });

  it('spools hook writes when the lock is held and replays them on the next open', async () => {
    await seedSharedThread();
    const holder = openRaw(dbPath);
    holder.exec('BEGIN IMMEDIATE');
    let hook: WorkerResult;
    try {
      hook = await runWorker(['hook', dbPath, 'locked', '1']);
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
    const output = expectSuccess(hook);
    expect(numberField(output, 'spooled')).toBe(1);
    expect(p95(numberArrayField(output, 'durations'))).toBeLessThan(HOOK_P95_BUDGET_MS * 5);

    const { storage, replay } = await openStorage({ type: 'sqlite', dbPath });
    try {
      expect(replay).toEqual({ applied: 1, duplicates: 0, quarantined: 0, remaining: 0 });
      expect(await storage.getCheckpointById('hook-locked-00000')).toMatchObject({ source: 'git' });
    } finally {
      await storage.close();
    }
  }, 30_000);

  it('replays one spool from several processes without duplicates or overwritten thread state', async () => {
    const records = 30;
    const spool = createCheckpointSpool(path.join(directory, 'spool'));
    for (let index = 0; index < records; index += 1) {
      await spool.enqueue({
        version: 2,
        command: {
          checkpoint: {
            id: `replayed-${String(index).padStart(3, '0')}`,
            source: 'git',
            type: index === records - 1 ? 'completed' : 'progress',
            summary: `Replayed ${index}`,
            createdAt: new Date(Date.UTC(2025, 0, 2, 0, 0, index)).toISOString(),
          },
          target: {
            kind: 'resolve',
            project: { key: 'worklog', displayName: 'worklog' },
            branch: 'main',
            newThread: { id: 'spooled', title: 'Spooled' },
          },
        },
      });
    }

    const results = await Promise.all(Array.from({ length: 3 }, () => runWorker(['replay', dbPath])));
    const outputs = results.map(expectSuccess);
    expect(outputs.reduce<number>((sum, output) => sum + numberField(output, 'applied'), 0)).toBe(records);
    for (const output of outputs) {
      expect(numberField(output, 'quarantined')).toBe(0);
    }
    expect(fs.readdirSync(path.join(directory, 'spool')).filter((name) => name.endsWith('.json'))).toEqual([]);

    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    try {
      expect(await adapter.listCheckpoints({ threadId: 'spooled', limit: 100 })).toHaveLength(records);
      expect(await adapter.listThreads({ includeArchived: true })).toHaveLength(1);
      expect(await adapter.getThreadById('spooled')).toMatchObject({
        status: 'completed',
        updatedAt: new Date(Date.UTC(2025, 0, 2, 0, 0, records - 1)).toISOString(),
      });
    } finally {
      await adapter.close();
    }
  }, 60_000);
});
