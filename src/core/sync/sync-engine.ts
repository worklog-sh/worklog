import {
  MAX_PAGE_LIMIT,
  stripUrlCredentials,
  type Checkpoint,
  type Project,
  type ProjectAlias,
  type StorageAdapter,
  type SyncPullApplyInput,
  type Thread,
} from '../../storage/contracts.js';
import { redactText } from '../redaction/index.js';
import { stripUnsafeChars } from '../views/budget.js';
import { createSyncClient, type SyncClient } from './client.js';
import {
  SyncError,
  type SyncFetch,
  type SyncMode,
  type SyncPullResponse,
  type SyncPushPayload,
  type SyncResult,
} from './types.js';

const ISO_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const isCanonicalIsoTimestamp = (value: string): boolean => {
  if (!ISO_UTC_TIMESTAMP.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
};

export const DEFAULT_MAX_BATCH_ITEMS = 500;
export const DEFAULT_PULL_LIMIT = 500;
export const MAX_PULL_PAGES = 200;

export type RunSyncOptions = {
  readonly storage: StorageAdapter;
  readonly syncUrl: string;
  readonly syncToken: string;
  readonly mode?: SyncMode;
  readonly fetchImpl?: SyncFetch;
  readonly now?: () => Date;
  readonly maxBatchItems?: number;
  readonly pullLimit?: number;
  readonly maxPullPages?: number;
  readonly sinceIso?: string;
  readonly timeoutMs?: number;
};

const cleanText = (text: string): string => redactText(stripUnsafeChars(text));

const cleanOptionalText = (text: string | undefined): string | undefined => {
  if (text === undefined || text === '') {
    return undefined;
  }
  const cleaned = cleanText(text);
  return cleaned === '' ? undefined : cleaned;
};

const cleanRemoteUrl = (url: string | undefined): string | undefined => {
  if (url === undefined || url === '') {
    return undefined;
  }
  const cleaned = cleanText(stripUrlCredentials(url));
  return cleaned === '' ? undefined : cleaned;
};

const chunk = <T>(items: readonly T[], size: number): T[][] => {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
};

const listAllThreads = async (storage: StorageAdapter): Promise<Thread[]> => {
  const threads: Thread[] = [];
  for (let offset = 0; ; offset += MAX_PAGE_LIMIT) {
    const page = await storage.listThreads({ includeArchived: true, offset, limit: MAX_PAGE_LIMIT });
    threads.push(...page);
    if (page.length < MAX_PAGE_LIMIT) {
      return threads;
    }
  }
};

const toPushProject = (project: Project) => {
  const remoteUrl = cleanRemoteUrl(project.remoteUrl);
  return {
    id: project.id,
    displayName: cleanText(project.displayName).trim() || project.id,
    ...(remoteUrl === undefined ? {} : { remoteUrl }),
    createdAt: project.createdAt,
  };
};

const toPushAlias = (alias: ProjectAlias) => ({
  alias: alias.alias,
  projectId: alias.projectId,
  createdAt: alias.createdAt,
});

const toPushThread = (thread: Thread) => {
  const latestBranch = cleanOptionalText(thread.latestBranch);
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: cleanText(thread.title).trim() || thread.id,
    titleUpdatedAt: thread.updatedAt,
    ...(latestBranch === undefined ? {} : { latestBranch }),
    createdAt: thread.createdAt,
    ...(thread.archivedAt === undefined ? {} : { archivedAt: thread.archivedAt }),
  };
};

const toPushCheckpoint = (cp: Checkpoint) => {
  const nextStep = cleanOptionalText(cp.nextStep);
  const branch = cleanOptionalText(cp.branch);
  return {
    id: cp.id,
    threadId: cp.threadId,
    source: cp.source,
    type: cp.type,
    summary: cleanText(cp.summary).trim() || '(redacted)',
    ...(nextStep === undefined ? {} : { nextStep }),
    ...(branch === undefined ? {} : { branch }),
    createdAt: cp.createdAt,
  };
};

const sanitizePullResponse = (response: SyncPullResponse): SyncPullApplyInput => ({
  projects: response.projects.map((p) => {
    const remoteUrl = cleanRemoteUrl(p.remoteUrl);
    return {
      id: p.id,
      displayName: cleanText(p.displayName).trim() || p.id,
      ...(remoteUrl === undefined ? {} : { remoteUrl }),
      createdAt: p.createdAt,
    };
  }),
  projectAliases: response.projectAliases.map((a) => ({
    alias: a.alias,
    projectId: a.projectId,
    createdAt: a.createdAt,
  })),
  threads: response.threads.map((t) => {
    const latestBranch = cleanOptionalText(t.latestBranch);
    const latestSummary = cleanOptionalText(t.latestSummary);
    const latestNextStep = cleanOptionalText(t.latestNextStep);
    return {
      id: t.id,
      projectId: t.projectId,
      title: cleanText(t.title).trim() || t.id,
      titleUpdatedAt: t.titleUpdatedAt,
      status: t.status,
      ...(latestBranch === undefined ? {} : { latestBranch }),
      ...(t.latestCheckpointId === undefined ? {} : { latestCheckpointId: t.latestCheckpointId }),
      ...(latestSummary === undefined ? {} : { latestSummary }),
      ...(latestNextStep === undefined ? {} : { latestNextStep }),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      ...(t.completedAt === undefined ? {} : { completedAt: t.completedAt }),
      ...(t.archivedAt === undefined ? {} : { archivedAt: t.archivedAt }),
    };
  }),
  checkpoints: response.checkpoints.map((c) => {
    const nextStep = cleanOptionalText(c.nextStep);
    const branch = cleanOptionalText(c.branch);
    return {
      id: c.id,
      threadId: c.threadId,
      source: c.source,
      type: c.type,
      summary: cleanText(c.summary).trim() || '(redacted)',
      ...(nextStep === undefined ? {} : { nextStep }),
      ...(branch === undefined ? {} : { branch }),
      createdAt: c.createdAt,
    };
  }),
  cursor: response.cursor,
});

const pushAll = async (
  storage: StorageAdapter,
  client: SyncClient,
  normalizedUrl: string,
  maxBatchItems: number,
  nowFn: () => Date,
  sinceIso?: string,
): Promise<SyncResult['pushed']> => {
  const pushed = { projects: 0, projectAliases: 0, threads: 0, checkpoints: 0, duplicateCheckpoints: 0 };

  const pushBatch = async (payload: SyncPushPayload, checkpointIds: readonly string[] = []): Promise<void> => {
    const res = await client.push(payload);
    if (
      checkpointIds.length > 0 &&
      res.accepted.checkpoints + res.duplicates.checkpoints !== checkpointIds.length
    ) {
      throw new SyncError('Sync server returned an inconsistent checkpoint acceptance count.', 'SYNC_PROTOCOL');
    }
    pushed.projects += res.accepted.projects;
    pushed.projectAliases += res.accepted.projectAliases;
    pushed.threads += res.accepted.threads;
    pushed.checkpoints += res.accepted.checkpoints;
    pushed.duplicateCheckpoints += res.duplicates.checkpoints;
    if (checkpointIds.length > 0) {
      await storage.markCheckpointsSynced(normalizedUrl, checkpointIds, nowFn().toISOString());
    }
  };

  // Snapshot checkpoints first so concurrent writes during push never reference unpushed parents.
  const unsyncedAll: Checkpoint[] = [];
  const seenIds = new Set<string>();
  const firstUnsynced = await storage.listUnsyncedCheckpoints(normalizedUrl, maxBatchItems);
  for (const cp of firstUnsynced) {
    if (!seenIds.has(cp.id)) {
      seenIds.add(cp.id);
      unsyncedAll.push(cp);
    }
  }

  const allProjects = await storage.listProjects();
  const allAliases = await storage.listProjectAliases();
  const allThreads = await listAllThreads(storage);

  let projects: ReturnType<typeof toPushProject>[];
  let aliases: ReturnType<typeof toPushAlias>[];
  let threads: ReturnType<typeof toPushThread>[];
  if (sinceIso === undefined) {
    projects = allProjects.map(toPushProject);
    aliases = allAliases.map(toPushAlias);
    threads = allThreads.map(toPushThread);
  } else {
    const unsyncedThreadIds = new Set(unsyncedAll.map((cp) => cp.threadId));
    const filteredThreads = allThreads.filter(
      (t) => unsyncedThreadIds.has(t.id) || t.updatedAt >= sinceIso || (t.archivedAt !== undefined && t.archivedAt >= sinceIso),
    );
    const filteredAliases = allAliases.filter((a) => a.createdAt >= sinceIso);
    const neededProjectIds = new Set([
      ...filteredThreads.map((t) => t.projectId),
      ...filteredAliases.map((a) => a.projectId),
    ]);
    projects = allProjects.filter((p) => neededProjectIds.has(p.id) || p.createdAt >= sinceIso).map(toPushProject);
    aliases = filteredAliases.map(toPushAlias);
    threads = filteredThreads.map(toPushThread);
  }

  const totalItems = projects.length + aliases.length + threads.length + unsyncedAll.length;
  if (totalItems === 0) {
    return pushed;
  }

  if (totalItems <= maxBatchItems) {
    await pushBatch(
      {
        ...(projects.length > 0 ? { projects } : {}),
        ...(aliases.length > 0 ? { projectAliases: aliases } : {}),
        ...(threads.length > 0 ? { threads } : {}),
        ...(unsyncedAll.length > 0 ? { checkpoints: unsyncedAll.map(toPushCheckpoint) } : {}),
      },
      unsyncedAll.map((cp) => cp.id),
    );
  } else {
    for (const part of chunk(projects, maxBatchItems)) {
      await pushBatch({ projects: part });
    }
    for (const part of chunk(aliases, maxBatchItems)) {
      await pushBatch({ projectAliases: part });
    }
    for (const part of chunk(threads, maxBatchItems)) {
      await pushBatch({ threads: part });
    }
    for (const part of chunk(unsyncedAll, maxBatchItems)) {
      await pushBatch({ checkpoints: part.map(toPushCheckpoint) }, part.map((cp) => cp.id));
    }
  }

  if (firstUnsynced.length === maxBatchItems) {
    for (;;) {
      const more = await storage.listUnsyncedCheckpoints(normalizedUrl, maxBatchItems);
      if (more.length === 0) {
        break;
      }
      // Refresh parents before each overflow page in case new local threads arrived concurrently.
      const extraProjects = (await storage.listProjects()).map(toPushProject);
      const extraThreads = (await listAllThreads(storage)).map(toPushThread);
      const neededThreadIds = new Set(more.map((cp) => cp.threadId));
      const neededThreads = extraThreads.filter((t) => neededThreadIds.has(t.id));
      const neededProjectIds = new Set(neededThreads.map((t) => t.projectId));
      const neededProjects = extraProjects.filter((p) => neededProjectIds.has(p.id));
      for (const part of chunk(neededProjects, maxBatchItems)) {
        await pushBatch({ projects: part });
      }
      for (const part of chunk(neededThreads, maxBatchItems)) {
        await pushBatch({ threads: part });
      }
      await pushBatch({ checkpoints: more.map(toPushCheckpoint) }, more.map((cp) => cp.id));
      if (more.length < maxBatchItems) {
        break;
      }
    }
  }

  return pushed;
};

const pullAll = async (
  storage: StorageAdapter,
  client: SyncClient,
  normalizedUrl: string,
  initialCursor: number,
  pullLimit: number,
  maxPullPages: number,
  nowFn: () => Date,
): Promise<{ readonly pulled: SyncResult['pulled']; readonly cursor: number }> => {
  const pulled = { pages: 0, projects: 0, projectAliases: 0, threads: 0, checkpoints: 0 };
  let cursor = initialCursor;

  for (let page = 0; page < maxPullPages; page += 1) {
    const response = await client.pull(cursor, pullLimit);
    if (response.cursor < cursor || (response.hasMore && response.cursor <= cursor)) {
      throw new SyncError('Sync server returned a non-advancing cursor.', 'SYNC_PROTOCOL');
    }
    const applied = await storage.applySyncPull(
      normalizedUrl,
      sanitizePullResponse(response),
      nowFn().toISOString(),
    );
    pulled.pages += 1;
    pulled.projects += applied.projectsUpserted;
    pulled.projectAliases += applied.aliasesUpserted;
    pulled.threads += applied.threadsUpserted;
    pulled.checkpoints += applied.checkpointsInserted;
    cursor = response.cursor;
    if (!response.hasMore) {
      return { pulled, cursor };
    }
  }

  throw new SyncError('Sync pull exceeded maximum page limit; run wl sync again to continue.', 'SYNC_PROTOCOL');
};

/** Runs bidirectional, push-only, or pull-only sync between local storage and worklog-sync. */
export const runSync = async (options: RunSyncOptions): Promise<SyncResult> => {
  const mode: SyncMode = options.mode ?? 'both';
  const maxBatchItems = options.maxBatchItems ?? DEFAULT_MAX_BATCH_ITEMS;
  const pullLimit = options.pullLimit ?? DEFAULT_PULL_LIMIT;
  const maxPullPages = options.maxPullPages ?? MAX_PULL_PAGES;
  if (!Number.isSafeInteger(maxBatchItems) || maxBatchItems < 1) {
    throw new SyncError('maxBatchItems must be a positive integer.', 'SYNC_PROTOCOL');
  }
  if (!Number.isSafeInteger(pullLimit) || pullLimit < 1) {
    throw new SyncError('pullLimit must be a positive integer.', 'SYNC_PROTOCOL');
  }
  if (!Number.isSafeInteger(maxPullPages) || maxPullPages < 1) {
    throw new SyncError('maxPullPages must be a positive integer.', 'SYNC_PROTOCOL');
  }
  if (options.sinceIso !== undefined && !isCanonicalIsoTimestamp(options.sinceIso)) {
    throw new SyncError('sinceIso must be a valid canonical ISO-8601 UTC timestamp.', 'SYNC_PROTOCOL');
  }

  const nowFn = options.now ?? (() => new Date());
  const normalizedUrl = options.syncUrl.replace(/\/+$/, '');
  const client = createSyncClient({
    syncUrl: normalizedUrl,
    syncToken: options.syncToken,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });

  const pushed = mode === 'both' || mode === 'push'
    ? await pushAll(options.storage, client, normalizedUrl, maxBatchItems, nowFn, options.sinceIso)
    : { projects: 0, projectAliases: 0, threads: 0, checkpoints: 0, duplicateCheckpoints: 0 };

  const initialCursor = (await options.storage.getSyncCursor(normalizedUrl)).lastPullCursor;
  if (mode === 'both' || mode === 'pull') {
    const pullOutcome = await pullAll(
      options.storage,
      client,
      normalizedUrl,
      initialCursor,
      pullLimit,
      maxPullPages,
      nowFn,
    );
    return { mode, pushed, pulled: pullOutcome.pulled, cursor: pullOutcome.cursor };
  }

  return {
    mode,
    pushed,
    pulled: { pages: 0, projects: 0, projectAliases: 0, threads: 0, checkpoints: 0 },
    cursor: initialCursor,
  };
};
