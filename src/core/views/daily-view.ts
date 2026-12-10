import type { Thread, ThreadFilter } from '../../storage/contracts.js';
import { groupByProject, STALE_AFTER_DAYS } from '../thread-queries.js';
import { OPEN_STATUSES, projectIndex, resolveProject, toThreadView } from './project.js';
import { assertValidDate } from './time.js';
import type { DailyQuery, DailyView, ViewStorage } from './types.js';

const PAGE_SIZE = 1000;

const listAllThreads = async (storage: ViewStorage, filter: ThreadFilter): Promise<Thread[]> => {
  const threads: Thread[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await storage.listThreads({ ...filter, offset, limit: PAGE_SIZE });
    threads.push(...page);
    if (page.length < PAGE_SIZE) {
      return threads;
    }
  }
};

/** Open threads grouped by project; blocked first, then newest, with [STALE] flags. */
export const buildDailyView = async (storage: ViewStorage, query: DailyQuery, now: Date): Promise<DailyView> => {
  assertValidDate(now);
  const project = query.project === undefined ? null : await resolveProject(storage, query.project);
  const threads = await listAllThreads(storage, {
    status: OPEN_STATUSES,
    ...(project === null ? {} : { projectId: project.id }),
  });
  const projectsById = await projectIndex(storage);

  const projects = groupByProject(threads).map((group) => {
    const owner = projectsById.get(group.projectId);
    const projectName = owner?.displayName ?? group.projectId;
    return {
      projectId: group.projectId,
      projectName,
      threads: group.threads.map((thread) =>
        toThreadView(thread, projectName, now, owner?.activeThreadId === thread.id),
      ),
    };
  });
  const views = projects.flatMap((group) => group.threads);

  return {
    kind: 'daily',
    generatedAt: now.toISOString(),
    staleAfterHours: STALE_AFTER_DAYS * 24,
    projectId: project?.id ?? null,
    totals: {
      blocked: views.filter(({ status }) => status === 'blocked').length,
      inProgress: views.filter(({ status }) => status === 'in_progress').length,
      stale: views.filter(({ stale }) => stale).length,
    },
    projects,
  };
};
