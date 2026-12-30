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
import { createSyncClient } from './client.js';
import {
  SyncError,
  type SyncFetch,
  type SyncMode,
  type SyncPullResponse,
  type SyncPushPayload,
  type SyncResult,
} from './types.js';

export const DEFAULT_MAX_BATCH_ITEMS = 500;
export const DEFAULT_PULL_LIMIT = 500;
const MAX_PULL_PAGES = 200;

export type RunSyncOptions = {
  readonly storage: StorageAdapter;
  readonly syncUrl: string;
  readonly syncToken: string;
  readonly mode?: SyncMode;
  readonly fetchImpl?: SyncFetch;
  readonly now?: () => Date;
  readonly maxBatchItems?: number;
  readonly pullLimit?: number;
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

/** Runs bidirectional, push-only, or pull-only sync between local storage and worklog-sync. */
export const runSync = async (options: RunSyncOptions): Promise<SyncResult> => {
  const mode: SyncMode = options.mode ?? 'both';
  const maxBatchItems = options.maxBatchItems ?? DEFAULT_MAX_BATCH_ITEMS;
  const pullLimit = options.pullLimit ?? DEFAULT_PULL_LIMIT;
  const nowFn = options.now ?? (() => new Date());
  const normalizedUrl = options.syncUrl.replace(/\/+$/, '');
  const client = createSyncClient({
    syncUrl: normalizedUrl,
    syncToken: options.syncToken,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });

  const pushed = { projects: 0, projectAliases: 0, threads: 0, checkpoints: 0, duplicateCheckpoints: 0 };
  const pulled = { pages: 0, projects: 0, projectAliases: 0, threads: 0, checkpoints: 0 };
  let cursor = (await options.storage.getSyncCursor(normalizedUrl)).lastPullCursor;

  const pushBatch = async (payload: SyncPushPayload, checkpointIds: readonly string[] = []): Promise<void> => {
    const res = await client.push(payload);
    pushed.projects += res.accepted.projects;
    pushed.projectAliases += res.accepted.projectAliases;
    pushed.threads += res.accepted.threads;
    pushed.checkpoints += res.accepted.checkpoints;
    pushed.duplicateCheckpoints += res.duplicates.checkpoints;
    if (checkpointIds.length > 0) {
      await options.storage.markCheckpointsSynced(normalizedUrl, checkpointIds, nowFn().toISOString());
    }
  };

  if (mode === 'both' || mode === 'push') {
    const projects = (await options.storage.listProjects()).map(toPushProject);
    const aliases = (await options.storage.listProjectAliases()).map(toPushAlias);
    const threads = (await listAllThreads(options.storage)).map(toPushThread);

    // Push parent entities strictly before checkpoints so foreign keys always exist server-side.
    for (const part of chunk(projects, maxBatchItems)) {
      await pushBatch({ projects: part });
    }
    for (const part of chunk(aliases, maxBatchItems)) {
      await pushBatch({ projectAliases: part });
    }
    for (const part of chunk(threads, maxBatchItems)) {
      await pushBatch({ threads: part });
    }

    for (;;) {
      const unsynced = await options.storage.listUnsyncedCheckpoints(normalizedUrl, maxBatchItems);
      if (unsynced.length === 0) {
        break;
      }
      await pushBatch(
        { checkpoints: unsynced.map(toPushCheckpoint) },
        unsynced.map((cp) => cp.id),
      );
      if (unsynced.length < maxBatchItems) {
        break;
      }
    }
  }

  if (mode === 'both' || mode === 'pull') {
    for (let page = 0; page < MAX_PULL_PAGES; page += 1) {
      const response = await client.pull(cursor, pullLimit);
      if (response.hasMore && response.cursor <= cursor) {
        throw new SyncError('Sync server returned a non-advancing cursor.', 'SYNC_PROTOCOL');
      }
      const applied = await options.storage.applySyncPull(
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
        break;
      }
    }
  }

  return { mode, pushed, pulled, cursor };
};
