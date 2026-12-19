import { ValidationError } from '../../storage/contracts.js';
import { listAllCheckpoints, listAllThreads, listThreadsByIds } from './pagination.js';
import { projectIndex, resolveProject, toThreadView } from './project.js';
import { assertValidDate } from './time.js';
import type {
  DailyCompletedThread,
  DailyQuery,
  DailyView,
  DailyWindowMode,
  ThreadView,
  ViewStorage,
} from './types.js';

export const DAILY_MIN_DAYS = 1;
export const DAILY_MAX_DAYS = 90;
export const DAILY_MAX_AUTO_LOOKBACK_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

const startOfUtcDayMs = (date: Date): number => {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
};

const validateDays = (days: number): number => {
  if (!Number.isInteger(days) || days < DAILY_MIN_DAYS || days > DAILY_MAX_DAYS) {
    throw new ValidationError(`days must be an integer from ${DAILY_MIN_DAYS} to ${DAILY_MAX_DAYS}.`);
  }
  return days;
};

const resolveDailyWindow = async (
  storage: ViewStorage,
  projectId: string | null,
  days: number | undefined,
  now: Date,
): Promise<{ readonly since: string; readonly windowMode: DailyWindowMode; readonly days: number | null }> => {
  if (days !== undefined) {
    const validDays = validateDays(days);
    return {
      since: new Date(now.getTime() - validDays * DAY_MS).toISOString(),
      windowMode: 'days',
      days: validDays,
    };
  }

  const todayStartMs = startOfUtcDayMs(now);
  const lookbackFloor = new Date(todayStartMs - DAILY_MAX_AUTO_LOOKBACK_DAYS * DAY_MS).toISOString();
  const beforeToday = new Date(todayStartMs - 1).toISOString();
  const prior = await storage.listCheckpoints({
    since: lookbackFloor,
    until: beforeToday,
    ...(projectId === null ? {} : { projectId }),
    limit: 1,
    order: 'desc',
  });
  const latestPrior = prior[0];
  const sinceMs = latestPrior === undefined
    ? todayStartMs - DAY_MS
    : startOfUtcDayMs(new Date(Date.parse(latestPrior.createdAt)));

  return {
    since: new Date(sinceMs).toISOString(),
    windowMode: 'last_active_day',
    days: null,
  };
};

const compareNewestFirst = (leftTime: string, leftId: string, rightTime: string, rightId: string): number => {
  return (leftTime < rightTime ? 1 : leftTime > rightTime ? -1 : 0)
    || (leftId < rightId ? -1 : leftId > rightId ? 1 : 0);
};

/** Standup view: recently completed, recently active in-progress, and all open blockers. */
export const buildDailyView = async (storage: ViewStorage, query: DailyQuery, now: Date): Promise<DailyView> => {
  assertValidDate(now);
  const project = query.project === undefined ? null : await resolveProject(storage, query.project);
  const projectId = project?.id ?? null;
  const until = now.toISOString();
  const window = await resolveDailyWindow(storage, projectId, query.days, now);

  const [checkpoints, blockedThreads, projectsById] = await Promise.all([
    listAllCheckpoints(storage, {
      since: window.since,
      until,
      ...(projectId === null ? {} : { projectId }),
    }),
    listAllThreads(storage, {
      status: ['blocked'],
      ...(projectId === null ? {} : { projectId }),
    }),
    projectIndex(storage),
  ]);

  const touchedIds = [...new Set(checkpoints.map((checkpoint) => checkpoint.threadId))];
  const touchedThreads = touchedIds.length === 0 ? [] : await listThreadsByIds(storage, touchedIds);

  const completed: DailyCompletedThread[] = [];
  const inProgress: ThreadView[] = [];
  for (const thread of touchedThreads) {
    const owner = projectsById.get(thread.projectId);
    const projectName = owner?.displayName ?? thread.projectId;
    if (thread.status === 'completed') {
      const completedAt = thread.completedAt ?? null;
      if ((completedAt ?? thread.updatedAt) >= window.since) {
        completed.push({
          ...toThreadView(thread, projectName, now, false),
          nextStep: null,
          completedAt,
        });
      }
    } else if (thread.status === 'in_progress') {
      inProgress.push(toThreadView(thread, projectName, now, owner?.activeThreadId === thread.id));
    }
  }

  completed.sort((left, right) =>
    compareNewestFirst(left.completedAt ?? left.updatedAt, left.id, right.completedAt ?? right.updatedAt, right.id),
  );
  inProgress.sort((left, right) => compareNewestFirst(left.updatedAt, left.id, right.updatedAt, right.id));

  const blocked = blockedThreads
    .map((thread) => {
      const owner = projectsById.get(thread.projectId);
      const projectName = owner?.displayName ?? thread.projectId;
      return toThreadView(thread, projectName, now, owner?.activeThreadId === thread.id);
    })
    .sort((left, right) => compareNewestFirst(left.updatedAt, left.id, right.updatedAt, right.id));

  return {
    kind: 'daily',
    generatedAt: until,
    since: window.since,
    windowMode: window.windowMode,
    days: window.days,
    projectId,
    totals: {
      completed: completed.length,
      inProgress: inProgress.length,
      blocked: blocked.length,
    },
    completed,
    inProgress,
    blocked,
  };
};
