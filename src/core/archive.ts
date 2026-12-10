import type { StorageAdapter } from '../storage/contracts.js';

/** Completed threads stay visible this long before WL-07 archiving hides them. */
export const COMPLETED_THREAD_RETENTION_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

export const archiveStaleCompletedThreads = async (
  storage: Pick<StorageAdapter, 'archiveCompletedThreads'>,
  now: Date = new Date(),
  retentionDays: number = COMPLETED_THREAD_RETENTION_DAYS,
): Promise<number> => {
  const nowTimestamp = now.getTime();
  if (!Number.isFinite(nowTimestamp)) {
    throw new RangeError('The archive reference time must be a valid date.');
  }

  const cutoff = new Date(nowTimestamp - retentionDays * DAY_MS).toISOString();
  return storage.archiveCompletedThreads(cutoff, now.toISOString());
};

export const archiveStaleThreads = archiveStaleCompletedThreads;
