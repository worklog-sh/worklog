import { ValidationError } from '../../storage/contracts.js';
import type { ThreadFilter, ThreadStatus } from '../../storage/contracts.js';
import { ALL_STATUSES, projectIndex, resolveProject, toThreadView } from './project.js';
import { assertValidDate } from './time.js';
import type { ReadQuery, ReadView, ViewStorage } from './types.js';

export const READ_DEFAULT_LIMIT = 20;
export const READ_MAX_LIMIT = 1000;

export const assertLimit = (limit: number, max: number): void => {
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new ValidationError(`Limit must be an integer from 1 to ${max}.`);
  }
};

const uniqueStatuses = (statuses: readonly ThreadStatus[]): ThreadStatus[] => {
  const unique = [...new Set(statuses)];
  for (const status of unique) {
    if (!ALL_STATUSES.includes(status)) {
      throw new ValidationError(`Unknown status "${String(status)}".`);
    }
  }
  if (unique.length === 0) {
    throw new ValidationError('At least one status is required.');
  }
  return unique;
};

/** Threads matching the query, newest first, archived hidden unless requested. */
export const buildReadView = async (storage: ViewStorage, query: ReadQuery, now: Date): Promise<ReadView> => {
  assertValidDate(now);
  const limit = query.limit ?? READ_DEFAULT_LIMIT;
  assertLimit(limit, READ_MAX_LIMIT);
  const statuses = uniqueStatuses(query.statuses ?? ALL_STATUSES);
  const includeArchived = query.includeArchived ?? false;
  const project = query.project === undefined ? null : await resolveProject(storage, query.project);

  const filter: ThreadFilter = {
    status: statuses,
    includeArchived,
    ...(project === null ? {} : { projectId: project.id }),
  };
  const threads = await storage.listThreads({ ...filter, limit });
  // Storage caps pages at 1000, so probe one row past the page instead of asking for limit + 1.
  const truncated = threads.length === limit
    && (await storage.listThreads({ ...filter, offset: limit, limit: 1 })).length > 0;
  const projects = await projectIndex(storage);

  return {
    kind: 'read',
    generatedAt: now.toISOString(),
    statuses,
    projectId: project?.id ?? null,
    limit,
    includeArchived,
    truncated,
    threads: threads.map((thread) => {
      const owner = projects.get(thread.projectId);
      return toThreadView(
        thread,
        owner?.displayName ?? thread.projectId,
        now,
        owner?.activeThreadId === thread.id,
      );
    }),
  };
};
