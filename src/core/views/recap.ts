import { ValidationError, type Checkpoint, type Thread } from '../../storage/contracts.js';
import { compareForDaily } from '../thread-queries.js';
import { clip } from './budget.js';
import { projectIndex, resolveProject, toThreadView } from './project.js';
import { assertValidDate } from './time.js';
import type { RecapProjectGroup, RecapQuery, RecapThreadItem, RecapView, ViewStorage } from './types.js';

type CheckpointFilter = NonNullable<Parameters<ViewStorage['listCheckpoints']>[0]>;

export const RECAP_DEFAULT_DAYS = 7;
export const RECAP_MIN_DAYS = 1;
export const RECAP_MAX_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 1000;
const MAX_HIGHLIGHTS = 3;
const HIGHLIGHT_MAX_CHARS = 160;

const listAllCheckpoints = async (storage: ViewStorage, filter: CheckpointFilter): Promise<Checkpoint[]> => {
  const checkpoints: Checkpoint[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await storage.listCheckpoints({ ...filter, offset, limit: PAGE_SIZE, order: 'desc' });
    checkpoints.push(...page);
    if (page.length < PAGE_SIZE) {
      return checkpoints;
    }
  }
};

const listThreadsByIds = async (storage: ViewStorage, ids: readonly string[]): Promise<Thread[]> => {
  const threads: Thread[] = [];
  for (let start = 0; start < ids.length; start += PAGE_SIZE) {
    const chunk = ids.slice(start, start + PAGE_SIZE);
    const page = await storage.listThreads({ ids: chunk, includeArchived: true, limit: PAGE_SIZE });
    threads.push(...page);
  }
  return threads;
};

const validateDays = (days: number | undefined): number => {
  const resolved = days ?? RECAP_DEFAULT_DAYS;
  if (!Number.isInteger(resolved) || resolved < RECAP_MIN_DAYS || resolved > RECAP_MAX_DAYS) {
    throw new ValidationError(`days must be an integer from ${RECAP_MIN_DAYS} to ${RECAP_MAX_DAYS}.`);
  }
  return resolved;
};

const compareCompleted = (left: RecapThreadItem, right: RecapThreadItem): number => {
  const leftTime = left.completedAt ?? left.updatedAt;
  const rightTime = right.completedAt ?? right.updatedAt;
  return (leftTime < rightTime ? 1 : leftTime > rightTime ? -1 : 0)
    || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
};

const extractHighlights = (checkpoints: readonly Checkpoint[]): string[] => {
  const highlights: string[] = [];
  for (const checkpoint of checkpoints) {
    const trimmed = checkpoint.summary.trim();
    if (trimmed !== '') {
      highlights.push(clip(trimmed, HIGHLIGHT_MAX_CHARS));
      if (highlights.length >= MAX_HIGHLIGHTS) {
        break;
      }
    }
  }
  return highlights;
};

/** Windowed recap grouped by project, separating completed and active threads. */
export const buildRecapView = async (storage: ViewStorage, query: RecapQuery, now: Date): Promise<RecapView> => {
  assertValidDate(now);
  const days = validateDays(query.days);
  const since = new Date(now.getTime() - days * DAY_MS).toISOString();
  const until = now.toISOString();

  const project = query.project === undefined ? null : await resolveProject(storage, query.project);
  const checkpoints = await listAllCheckpoints(storage, {
    since,
    until,
    ...(project === null ? {} : { projectId: project.id }),
  });

  const checkpointsByThread = new Map<string, Checkpoint[]>();
  for (const checkpoint of checkpoints) {
    const list = checkpointsByThread.get(checkpoint.threadId);
    if (list === undefined) {
      checkpointsByThread.set(checkpoint.threadId, [checkpoint]);
    } else {
      list.push(checkpoint);
    }
  }

  const threadIds = [...checkpointsByThread.keys()];
  const threads = threadIds.length === 0 ? [] : await listThreadsByIds(storage, threadIds);
  const projectsById = await projectIndex(storage);

  const toRecapItem = (thread: Thread, projectName: string, active: boolean): RecapThreadItem => {
    const threadCheckpoints = checkpointsByThread.get(thread.id) ?? [];
    const base = toThreadView(thread, projectName, now, active);
    return {
      ...base,
      nextStep: thread.status === 'completed' ? null : base.nextStep,
      checkpointCount: threadCheckpoints.length,
      highlights: extractHighlights(threadCheckpoints),
      completedAt: thread.completedAt ?? null,
    };
  };

  const grouped = new Map<string, { completed: RecapThreadItem[]; active: Thread[] }>();
  for (const thread of threads) {
    const owner = projectsById.get(thread.projectId);
    const projectName = owner?.displayName ?? thread.projectId;
    const bucket = grouped.get(thread.projectId) ?? { completed: [], active: [] };
    if (thread.status === 'completed') {
      bucket.completed.push(toRecapItem(thread, projectName, false));
    } else {
      bucket.active.push(thread);
    }
    grouped.set(thread.projectId, bucket);
  }

  const projects: RecapProjectGroup[] = [...grouped.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([projectId, bucket]) => {
      const owner = projectsById.get(projectId);
      const projectName = owner?.displayName ?? projectId;
      const activeItems = bucket.active
        .sort(compareForDaily)
        .map((thread) => toRecapItem(thread, projectName, owner?.activeThreadId === thread.id));
      return {
        projectId,
        projectName,
        completed: bucket.completed.sort(compareCompleted),
        active: activeItems,
      };
    });

  const allCompleted = projects.flatMap((group) => group.completed);
  const allActive = projects.flatMap((group) => group.active);

  return {
    kind: 'recap',
    generatedAt: until,
    since,
    days,
    projectId: project?.id ?? null,
    totals: {
      projects: projects.length,
      completed: allCompleted.length,
      blocked: allActive.filter(({ status }) => status === 'blocked').length,
      inProgress: allActive.filter(({ status }) => status === 'in_progress').length,
      checkpoints: checkpoints.length,
    },
    projects,
  };
};
