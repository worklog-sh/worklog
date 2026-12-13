import type { StorageAdapter } from '../storage/contracts.js';
import { archiveStaleCompletedThreads } from './archive.js';
import type { WorkLogConfig } from './config/index.js';
import { redactText } from './redaction/index.js';
import { createThreadService, type ThreadService } from './thread-service.js';
import { stripUnsafeChars } from './views/budget.js';

export type AppContext = {
  readonly config: WorkLogConfig;
  readonly storage: StorageAdapter;
  readonly threads: ThreadService;
  close(): Promise<void>;
};

export type OpenAppOptions = {
  readonly now?: () => Date;
};

/** Composition root: the only place the CLI gets a storage adapter; swap adapters here. */
export const openApp = async (
  config: WorkLogConfig,
  options: OpenAppOptions = {},
): Promise<AppContext> => {
  const now = options.now ?? (() => new Date());
  // Lazy import keeps --help/--version fast without eagerly loading SQLite.
  const { openStorage } = await import('../storage/open.js');
  const { storage } = await openStorage(
    { type: 'sqlite', dbPath: config.dbPath },
    { sanitizeText: (text) => redactText(stripUnsafeChars(text)) },
  );
  try {
    await archiveStaleCompletedThreads(storage, now(), config.archiveAfterDays);
  } catch (error) {
    await storage.close();
    throw error;
  }
  return {
    config,
    storage,
    threads: createThreadService({ storage, now }),
    close: () => storage.close(),
  };
};
