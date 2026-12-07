import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import { checkpoint, makeTempDir, removeDir, thread } from './sqlite-helpers.js';

const LATENCY_BUDGET_MS = 50;
const SEEDED = 2000;
const SAMPLES = 50;

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
};

describe('SQLite latency', () => {
  let directory: string;
  let adapter: SqliteStorageAdapter;

  beforeEach(async () => {
    directory = makeTempDir();
    adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath: path.join(directory, 'log.db') });
    await adapter.init();
    await adapter.upsertThread(thread('perf'));
    for (let index = 0; index < SEEDED; index += 1) {
      await adapter.appendCheckpoint(
        checkpoint(`seed-${index}`, 'perf', { createdAt: new Date(Date.UTC(2025, 0, 1, 0, 0, index)).toISOString() }),
      );
    }
  });

  afterEach(async () => {
    await adapter.close();
    removeDir(directory);
  });

  it(`keeps p95 write and read latency under ${LATENCY_BUDGET_MS}ms on a file database`, async () => {
    const writes: number[] = [];
    const reads: number[] = [];

    for (let index = 0; index < SAMPLES; index += 1) {
      let start = performance.now();
      await adapter.appendCheckpoint(
        checkpoint(`sample-${index}`, 'perf', { createdAt: new Date(Date.UTC(2025, 1, 1, 0, 0, index)).toISOString() }),
      );
      writes.push(performance.now() - start);

      start = performance.now();
      await adapter.listCheckpoints({ threadId: 'perf', limit: 50 });
      reads.push(performance.now() - start);
    }

    expect(p95(writes)).toBeLessThan(LATENCY_BUDGET_MS);
    expect(p95(reads)).toBeLessThan(LATENCY_BUDGET_MS);
  }, 60_000);
});
