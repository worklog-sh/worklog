import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import { checkpoint, makeTempDir, openRaw, p95, removeDir, thread } from './sqlite-helpers.js';

const LATENCY_BUDGET_MS = 50;
const SEEDED_THREADS = 200;
const SEEDED_CHECKPOINTS = 20_000;
const SAMPLES = 50;
const OPEN_SAMPLES = 40;

const isoAt = (seconds: number): string => new Date(Date.UTC(2025, 0, 1) + seconds * 1000).toISOString();

const measure = async (work: (index: number) => Promise<unknown>, samples = SAMPLES): Promise<number> => {
  const durations: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    const start = performance.now();
    await work(index);
    durations.push(performance.now() - start);
  }
  return p95(durations);
};

describe(`SQLite latency with ${SEEDED_CHECKPOINTS} checkpoints`, () => {
  let directory: string;
  let dbPath: string;
  let adapter: SqliteStorageAdapter;

  beforeAll(async () => {
    directory = makeTempDir();
    dbPath = path.join(directory, 'log.db');
    const setup = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await setup.init();
    await setup.close();

    const raw = openRaw(dbPath);
    const insertThread = raw.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, NULL, ?, ?)');
    const insertCheckpoint = raw.prepare('INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, NULL, ?)');
    raw.transaction(() => {
      for (let index = 0; index < SEEDED_THREADS; index += 1) {
        const status = index % 4 === 0 ? 'finished' : 'active';
        insertThread.run(`t-${index}`, `project-${index % 10}`, `Thread ${index}`, status, isoAt(0), isoAt(index));
      }
      for (let index = 0; index < SEEDED_CHECKPOINTS; index += 1) {
        const source = index % 3 === 0 ? 'git' : 'agent';
        insertCheckpoint.run(`seed-${index}`, `t-${index % SEEDED_THREADS}`, source, 'progress', `s ${index}`, isoAt(index));
      }
    })();
    raw.close();

    adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
  }, 60_000);

  afterAll(async () => {
    await adapter.close();
    removeDir(directory);
  });

  it(`keeps p95 under ${LATENCY_BUDGET_MS}ms for every adapter operation`, async () => {
    const results = {
      upsertThread: await measure((index) => adapter.upsertThread(thread(`perf-${index}`))),
      getThreadById: await measure((index) => adapter.getThreadById(`t-${index}`)),
      listThreads: await measure((index) => adapter.listThreads({ project: `project-${index % 10}`, status: 'active' })),
      appendCheckpoint: await measure((index) =>
        adapter.appendCheckpoint(checkpoint(`sample-${index}`, `t-${index}`, { createdAt: isoAt(SEEDED_CHECKPOINTS + index) })),
      ),
      getCheckpointById: await measure((index) => adapter.getCheckpointById(`seed-${index * 97}`)),
      listByThread: await measure((index) => adapter.listCheckpoints({ threadId: `t-${index}`, limit: 50 })),
      listByDateRange: await measure((index) =>
        adapter.listCheckpoints({ since: isoAt(index * 100), until: isoAt(index * 100 + 3600), limit: 100 }),
      ),
      listBySource: await measure(() => adapter.listCheckpoints({ source: 'git', limit: 50 })),
      archiveFinishedThreads: await measure((index) => adapter.archiveFinishedThreads(isoAt(index * 4))),
    };

    for (const [operation, value] of Object.entries(results)) {
      expect(value, operation).toBeLessThan(LATENCY_BUDGET_MS);
    }
  }, 60_000);

  it(`opens an existing database in under ${LATENCY_BUDGET_MS}ms (p95)`, async () => {
    const durations: number[] = [];
    for (let index = 0; index < OPEN_SAMPLES; index += 1) {
      const cold = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
      const start = performance.now();
      await cold.init();
      durations.push(performance.now() - start);
      await cold.close();
    }

    expect(p95(durations)).toBeLessThan(LATENCY_BUDGET_MS);
  }, 60_000);
});
