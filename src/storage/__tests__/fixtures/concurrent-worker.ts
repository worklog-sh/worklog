import process from 'node:process';
import { ConnectionError } from '../../errors.js';
import { openStorage, spoolForConfig } from '../../open.js';
import type { SpoolRecord } from '../../spool.js';
import type { SqliteStorageConfig } from '../../types.js';

const [mode, dbPath, workerId, countArg] = process.argv.slice(2);

const main = async (): Promise<void> => {
  if (dbPath === undefined || workerId === undefined) {
    throw new Error('usage: concurrent-worker <write|hook> <dbPath> <workerId> [count]');
  }
  const count = Number.parseInt(countArg ?? '1', 10);

  if (mode === 'write') {
    const config: SqliteStorageConfig = { type: 'sqlite', dbPath, busyTimeoutMs: 10000 };
    const { storage } = await openStorage(config, { replaySpool: false });
    try {
      await storage.upsertThread({
        id: `thread-${workerId}`,
        project: 'worklog',
        title: `Worker ${workerId}`,
        status: 'active',
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      });
      for (let index = 0; index < count; index += 1) {
        await storage.appendCheckpoint({
          id: `cp-${workerId}-${String(index).padStart(5, '0')}`,
          threadId: 'shared',
          source: 'agent',
          type: 'progress',
          summary: `worker ${workerId} write ${index}`,
          createdAt: new Date(Date.UTC(2025, 0, 2, 0, 0, 0, index)).toISOString(),
        });
      }
    } finally {
      await storage.close();
    }
    process.stdout.write(`${JSON.stringify({ written: count })}\n`);
    return;
  }

  if (mode === 'hook') {
    // Mirrors a Git hook: never wait on locks, spool instead of failing.
    const config: SqliteStorageConfig = { type: 'sqlite', dbPath, busyTimeoutMs: 0 };
    const record: SpoolRecord = {
      version: 1,
      checkpoint: {
        id: `hook-${workerId}`,
        threadId: 'shared',
        source: 'git',
        type: 'progress',
        summary: `hook ${workerId}`,
        createdAt: '2025-01-03T00:00:00.000Z',
      },
    };
    try {
      const { storage } = await openStorage(config, { replaySpool: false });
      try {
        await storage.appendCheckpoint(record.checkpoint);
      } finally {
        await storage.close();
      }
      process.stdout.write(`${JSON.stringify({ outcome: 'written' })}\n`);
    } catch (error) {
      if (!(error instanceof ConnectionError)) {
        throw error;
      }
      await spoolForConfig(config)?.enqueue(record);
      process.stdout.write(`${JSON.stringify({ outcome: 'spooled' })}\n`);
    }
    return;
  }

  throw new Error(`Unknown mode: ${mode ?? ''}`);
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
