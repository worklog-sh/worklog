import type { StorageAdapter } from './adapter.js';
import { createStorageAdapter } from './factory.js';
import { resolveDatabasePath } from './sqlite/paths.js';
import {
  createCheckpointSpool,
  spoolDirectoryFor,
  type CheckpointSpool,
  type SpoolReplayResult,
} from './spool.js';
import type { StorageConfig } from './types.js';

/**
 * Busy timeout for Git hooks: wait briefly for the write lock, then spool.
 * SQLite's busy handler sleeps in small steps that Windows rounds up to ~15.6 ms,
 * so the real wait is about 1.5x this value; 100 ms keeps hooks under 200 ms p95.
 */
export const GIT_HOOK_BUSY_TIMEOUT_MS = 100;

export type OpenStorageOptions = {
  /** Replay spooled Git hook writes after init. Defaults to true; Git hooks pass false. */
  replaySpool?: boolean;
};

export type OpenedStorage = {
  readonly storage: StorageAdapter;
  /** null for memory storage and ":memory:" databases. */
  readonly spool: CheckpointSpool | null;
  /** null when replay was skipped or no spool exists. */
  readonly replay: SpoolReplayResult | null;
};

/** Returns the hook spool for a config; usable even when the database cannot be opened. */
export const spoolForConfig = (config: StorageConfig): CheckpointSpool | null => {
  if (config.type !== 'sqlite') {
    return null;
  }
  const directory = spoolDirectoryFor(resolveDatabasePath(config.dbPath));
  return directory === null ? null : createCheckpointSpool(directory);
};

/** Creates and initializes storage, then replays any spooled hook writes. */
export const openStorage = async (
  config: StorageConfig,
  options: OpenStorageOptions = {},
): Promise<OpenedStorage> => {
  const storage = createStorageAdapter(config);
  const spool = spoolForConfig(config);
  await storage.init();

  if (spool === null || options.replaySpool === false) {
    return { storage, spool, replay: null };
  }

  try {
    const replay = await spool.replay(storage);
    return { storage, spool, replay };
  } catch (error) {
    await storage.close();
    throw error;
  }
};
