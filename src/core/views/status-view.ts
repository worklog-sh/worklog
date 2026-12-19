import { groupByProject, STALE_AFTER_DAYS } from '../thread-queries.js';
import { listAllThreads } from './pagination.js';
import { OPEN_STATUSES, projectIndex, resolveProject, toThreadView } from './project.js';
import { assertValidDate } from './time.js';
import type { StatusQuery, StatusView, ViewStorage } from './types.js';

/** Open threads grouped by project; blocked first, then newest, with [STALE] flags. */
export const buildStatusView = async (storage: ViewStorage, query: StatusQuery, now: Date): Promise<StatusView> => {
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
    kind: 'status',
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
