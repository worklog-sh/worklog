import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { ConnectionError } from '../../errors.js';
import { GIT_HOOK_BUSY_TIMEOUT_MS, openStorage, spoolForConfig } from '../../open.js';
import type { SpoolRecord } from '../../spool.js';
import type { SqliteStorageConfig } from '../../types.js';

const [mode, dbPath, workerId, countArg, extraArg] = process.argv.slice(2);

const print = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

const writeCheckpoints = async (path: string, id: string, count: number, pauseMs: number): Promise<void> => {
  const { storage } = await openStorage({ type: 'sqlite', dbPath: path, busyTimeoutMs: 10000 }, {
    replaySpool: false,
  });
  try {
    for (let index = 0; index < count; index += 1) {
      await storage.recordCheckpoint({
        checkpoint: {
          id: `cp-${id}-${String(index).padStart(5, '0')}`,
          source: 'agent',
          type: 'progress',
          summary: `worker ${id} write ${index}`,
          createdAt: new Date(Date.UTC(2025, 0, 2, 0, 0, 0, index)).toISOString(),
        },
        target: { kind: 'thread', threadId: 'shared' },
      });
      if (pauseMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, pauseMs));
      }
    }
  } finally {
    await storage.close();
  }
  print({ written: count });
};

const readCheckpoints = async (path: string, count: number): Promise<void> => {
  const { storage } = await openStorage({ type: 'sqlite', dbPath: path }, { replaySpool: false });
  let rows = 0;
  try {
    for (let index = 0; index < count; index += 1) {
      rows = (await storage.listCheckpoints({ threadId: 'shared', limit: 50 })).length;
    }
  } finally {
    await storage.close();
  }
  print({ reads: count, lastRows: rows });
};

/** Polls until other workers have written `rows` checkpoints, so timing starts under real contention. */
const waitForRows = async (path: string, rows: number): Promise<void> => {
  const { storage } = await openStorage({ type: 'sqlite', dbPath: path }, { replaySpool: false });
  try {
    while ((await storage.listCheckpoints({ threadId: 'shared', limit: rows })).length < rows) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    await storage.close();
  }
};

/** Mirrors the Git hook path: open without replay, record, spool on ConnectionError. */
const hookWrites = async (path: string, id: string, count: number, startAfterRows: number): Promise<void> => {
  const config: SqliteStorageConfig = { type: 'sqlite', dbPath: path, busyTimeoutMs: GIT_HOOK_BUSY_TIMEOUT_MS };
  if (startAfterRows > 0) {
    await waitForRows(path, startAfterRows);
  }
  const durations: number[] = [];
  let spooled = 0;

  for (let index = 0; index < count; index += 1) {
    const record: SpoolRecord = {
      version: 2,
      command: {
        checkpoint: {
          id: `hook-${id}-${String(index).padStart(5, '0')}`,
          source: 'git',
          type: 'progress',
          summary: `hook ${id} commit ${index}`,
          createdAt: new Date(Date.UTC(2025, 0, 3, 0, 0, 0, index)).toISOString(),
        },
        target: { kind: 'thread', threadId: 'shared' },
      },
    };
    const start = performance.now();
    try {
      const { storage } = await openStorage(config, { replaySpool: false });
      try {
        await storage.recordCheckpoint(record.command);
      } finally {
        await storage.close();
      }
    } catch (error) {
      if (!(error instanceof ConnectionError)) {
        throw error;
      }
      await spoolForConfig(config)?.enqueue(record);
      spooled += 1;
    }
    durations.push(performance.now() - start);
  }

  print({ durations, spooled });
};

const initOnly = async (path: string): Promise<void> => {
  const { storage } = await openStorage({ type: 'sqlite', dbPath: path }, { replaySpool: false });
  await storage.close();
  print({ initialized: true });
};

const replaySpool = async (path: string): Promise<void> => {
  const { storage, replay } = await openStorage({ type: 'sqlite', dbPath: path });
  await storage.close();
  print(replay);
};

const main = async (): Promise<void> => {
  if (dbPath === undefined) {
    throw new Error('usage: concurrent-worker <write|read|hook|init|replay> <dbPath> [workerId] [count]');
  }
  const id = workerId ?? '0';
  const count = Number.parseInt(countArg ?? '1', 10);

  switch (mode) {
    case 'write':
      return writeCheckpoints(dbPath, id, count, Number.parseInt(extraArg ?? '0', 10));
    case 'read':
      return readCheckpoints(dbPath, count);
    case 'hook':
      return hookWrites(dbPath, id, count, Number.parseInt(extraArg ?? '0', 10));
    case 'init':
      return initOnly(dbPath);
    case 'replay':
      return replaySpool(dbPath);
    default:
      throw new Error(`Unknown mode: ${mode ?? ''}`);
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
