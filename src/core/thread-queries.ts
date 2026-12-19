import type { Thread, ThreadStatus } from '../storage/contracts.js';

/** in_progress threads untouched for longer than this are flagged [STALE] by `status`. */
export const STALE_AFTER_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

const STATUS_RANK: Record<ThreadStatus, number> = { blocked: 0, in_progress: 1, completed: 2 };

export const isStale = (thread: Thread, now: Date, days: number = STALE_AFTER_DAYS): boolean => {
  return (
    thread.status === 'in_progress' &&
    now.getTime() - Date.parse(thread.updatedAt) > days * DAY_MS
  );
};

/** blocked first, then in_progress, then completed; newest first within a status. */
export const compareForStatus = (left: Thread, right: Thread): number => {
  return (
    STATUS_RANK[left.status] - STATUS_RANK[right.status] ||
    (left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0) ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );
};

export type ProjectGroup = { projectId: string; threads: Thread[] };

/** Groups by projectId (sorted by ID); threads keep compareForStatus order. */
export const groupByProject = (threads: readonly Thread[]): ProjectGroup[] => {
  const groups = new Map<string, Thread[]>();
  for (const thread of threads) {
    const group = groups.get(thread.projectId);
    if (group === undefined) {
      groups.set(thread.projectId, [thread]);
    } else {
      group.push(thread);
    }
  }
  return [...groups.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([projectId, group]) => ({ projectId, threads: group.sort(compareForStatus) }));
};
