import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStorage } from '../open.js';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import { makeTempDir, openRaw, removeDir, runWorker, thread, workerOutput } from './sqlite-helpers.js';

const WORKERS = 4;
const WRITES_PER_WORKER = 50;

describe('SQLite multi-process concurrency', () => {
  let directory: string;
  let dbPath: string;

  beforeEach(async () => {
    directory = makeTempDir();
    dbPath = path.join(directory, 'log.db');
    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    await adapter.upsertThread(thread('shared'));
    await adapter.close();
  });

  afterEach(() => {
    removeDir(directory);
  });

  it('never drops checkpoints when several processes write at once', async () => {
    const results = await Promise.all(
      Array.from({ length: WORKERS }, (_, index) =>
        runWorker(['write', dbPath, `w${index}`, String(WRITES_PER_WORKER)]),
      ),
    );

    for (const result of results) {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(workerOutput(result)).toEqual({ written: WRITES_PER_WORKER });
    }

    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    try {
      const checkpoints = await adapter.listCheckpoints({ threadId: 'shared', limit: 1000 });
      expect(checkpoints).toHaveLength(WORKERS * WRITES_PER_WORKER);
      expect(new Set(checkpoints.map(({ id }) => id)).size).toBe(WORKERS * WRITES_PER_WORKER);
    } finally {
      await adapter.close();
    }
  }, 60_000);

  it('lets readers proceed while another connection holds the write lock', async () => {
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

  it('spools hook writes under lock contention and replays them on the next open', async () => {
    const holder = openRaw(dbPath);
    holder.exec('BEGIN IMMEDIATE');
    let hook;
    try {
      hook = await runWorker(['hook', dbPath, 'locked']);
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
    expect(hook.exitCode, hook.stderr).toBe(0);
    expect(workerOutput(hook)).toEqual({ outcome: 'spooled' });

    const { storage, replay } = await openStorage({ type: 'sqlite', dbPath });
    try {
      expect(replay).toEqual({ applied: 1, duplicates: 0, quarantined: 0, remaining: 0 });
      expect(await storage.getCheckpointById('hook-locked')).toMatchObject({ source: 'git' });
    } finally {
      await storage.close();
    }
  }, 30_000);
});
