import { openStorage } from '../storage/open.js';
import type { StorageAdapter } from '../storage/adapter.js';
import type { WorkLogConfig } from './config/index.js';
import { createThreadService, type ThreadService } from './thread-service.js';

export type AppContext = {
  readonly config: WorkLogConfig;
  readonly storage: StorageAdapter;
  readonly threads: ThreadService;
  close(): Promise<void>;
};

/** Composition root: the only place the CLI gets a storage adapter; swap adapters here. */
export const openApp = async (config: WorkLogConfig): Promise<AppContext> => {
  const { storage } = await openStorage({ type: 'sqlite', dbPath: config.dbPath });
  return {
    config,
    storage,
    threads: createThreadService({ storage }),
    close: () => storage.close(),
  };
};
