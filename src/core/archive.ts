import type { StorageAdapter } from '../storage/adapter.js';

const FINISHED_THREAD_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

export async function archiveStaleFinishedThreads(
  storage: Pick<StorageAdapter, 'archiveFinishedThreads'>,
  now: Date = new Date(),
): Promise<number> {
  const nowTimestamp = now.getTime();
  if (!Number.isFinite(nowTimestamp)) {
    throw new RangeError('The archive reference time must be a valid date.');
  }

  const cutoff = new Date(nowTimestamp - FINISHED_THREAD_RETENTION_MS).toISOString();
  return storage.archiveFinishedThreads(cutoff);
}
