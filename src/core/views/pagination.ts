import type { Checkpoint, Thread, ThreadFilter } from '../../storage/contracts.js';
import type { ViewStorage } from './types.js';

type CheckpointFilter = NonNullable<Parameters<ViewStorage['listCheckpoints']>[0]>;

const PAGE_SIZE = 1000;

/** Pages through every thread matching `filter` without dropping rows past a single page. */
export const listAllThreads = async (storage: ViewStorage, filter: ThreadFilter): Promise<Thread[]> => {
  const threads: Thread[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await storage.listThreads({ ...filter, offset, limit: PAGE_SIZE });
    threads.push(...page);
    if (page.length < PAGE_SIZE) {
      return threads;
    }
  }
};

/** Pages through every checkpoint matching `filter` in descending timestamp order. */
export const listAllCheckpoints = async (storage: ViewStorage, filter: CheckpointFilter): Promise<Checkpoint[]> => {
  const checkpoints: Checkpoint[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await storage.listCheckpoints({ ...filter, offset, limit: PAGE_SIZE, order: 'desc' });
    checkpoints.push(...page);
    if (page.length < PAGE_SIZE) {
      return checkpoints;
    }
  }
};

/** Fetches threads for an arbitrary list of IDs in bounded page-sized chunks. */
export const listThreadsByIds = async (storage: ViewStorage, ids: readonly string[]): Promise<Thread[]> => {
  const threads: Thread[] = [];
  for (let start = 0; start < ids.length; start += PAGE_SIZE) {
    const chunk = ids.slice(start, start + PAGE_SIZE);
    const page = await storage.listThreads({ ids: chunk, includeArchived: true, limit: PAGE_SIZE });
    threads.push(...page);
  }
  return threads;
};
