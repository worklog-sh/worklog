import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  ALL_STATUSES,
  OPEN_STATUSES,
  buildHandoffView,
  buildReadView,
  displayTitle,
  inferProjectFromCwd,
  readGitBranch,
  renderJson,
  renderReadMarkdown,
  shortId,
} from '../core/index.js';
import type {
  HandoffTarget,
  ReadTextFile,
  ThreadService,
  ViewStorage,
  WorkLogConfig,
} from '../core/index.js';
import { NotFoundError, ValidationError, normalizeProjectKey } from '../storage/contracts.js';
import type { Thread } from '../storage/contracts.js';
import {
  MISSING_THREAD_ID_MESSAGE,
  type GetHandoffInput,
  type LogCheckpointInput,
  type LogCheckpointOutput,
  type OpenThreadSummary,
  type ReadLogsInput,
  type StartThreadInput,
  type StartThreadOutput,
  type SwitchThreadInput,
  type SwitchThreadOutput,
} from './schemas.js';

export type McpHandlerDeps = {
  readonly config: WorkLogConfig;
  readonly storage: ViewStorage;
  readonly threads: ThreadService;
  readonly cwd: string;
  readonly now: () => Date;
  readonly readFile?: ReadTextFile;
};

const textResult = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
});

const inferProject = (deps: McpHandlerDeps): string | undefined => {
  return inferProjectFromCwd(deps.cwd, deps.readFile) ?? deps.config.defaultProject;
};

const resolveProjectId = async (storage: ViewStorage, rawProject: string): Promise<string> => {
  const key = normalizeProjectKey(rawProject);
  const existing = await storage.findProject(key);
  return existing?.id ?? key;
};

const inferBranch = (deps: McpHandlerDeps, explicit: string | undefined, inferredFromCwd: boolean): string | undefined => {
  if (explicit !== undefined) {
    return explicit;
  }
  return inferredFromCwd ? (readGitBranch(deps.cwd, deps.readFile) ?? undefined) : undefined;
};

const inferBranchForThread = async (
  deps: McpHandlerDeps,
  explicit: string | undefined,
  threadProjectId: string,
): Promise<string | undefined> => {
  if (explicit !== undefined) {
    return explicit;
  }
  const cwdProject = inferProjectFromCwd(deps.cwd, deps.readFile);
  if (cwdProject === undefined || cwdProject === null) {
    return undefined;
  }
  const resolvedCwdProject = await resolveProjectId(deps.storage, cwdProject);
  return resolvedCwdProject === threadProjectId
    ? (readGitBranch(deps.cwd, deps.readFile) ?? undefined)
    : undefined;
};

const toOpenSummary = (thread: Thread, activeId: string | null): OpenThreadSummary => ({
  threadId: thread.id,
  title: displayTitle(thread),
  status: thread.status,
  active: thread.id === activeId,
  branch: thread.latestBranch ?? null,
  updatedAt: thread.updatedAt,
});

const candidateSummary = (candidates: readonly Thread[]): string => {
  return candidates.map((thread) => `${shortId(thread.id)} [${thread.status}] ${displayTitle(thread)}`).join('; ');
};

export const handleLogCheckpoint = async (
  deps: McpHandlerDeps,
  input: LogCheckpointInput,
): Promise<CallToolResult> => {
  const threadId = typeof input.threadId === 'string' ? input.threadId.trim() : '';
  if (threadId === '') {
    throw new ValidationError(MISSING_THREAD_ID_MESSAGE);
  }

  const existing = await deps.storage.getThreadById(threadId);
  if (existing === null) {
    throw new NotFoundError(
      `Thread "${threadId}" was not found. Call start_thread (for a new task) or read_logs (to find an existing open thread) first.`,
    );
  }

  if (input.project !== undefined) {
    const requestedProjectId = await resolveProjectId(deps.storage, input.project);
    if (requestedProjectId !== existing.projectId) {
      throw new ValidationError(
        `Project mismatch: thread "${threadId}" belongs to project "${existing.projectId}", not "${requestedProjectId}".`,
      );
    }
  }

  const branch = await inferBranchForThread(deps, input.branch, existing.projectId);

  const result = await deps.threads.record({
    source: 'agent',
    threadId: existing.id,
    summary: input.summary,
    status: input.status ?? 'in_progress',
    ...(input.nextStep === undefined ? {} : { nextStep: input.nextStep }),
    ...(input.type === undefined ? {} : { type: input.type }),
    ...(branch === undefined ? {} : { branch }),
  });

  const payload: LogCheckpointOutput = {
    threadId: result.thread.id,
    checkpointId: result.checkpoint.id,
    projectId: result.thread.projectId,
    title: displayTitle(result.thread),
    status: result.thread.status,
    branch: result.checkpoint.branch ?? null,
    threadCreated: result.threadCreated,
    reopened: result.reopened,
    activeThreadCleared: result.activeThreadCleared,
  };
  return textResult(JSON.stringify(payload, null, 2));
};

export const handleStartThread = async (
  deps: McpHandlerDeps,
  input: StartThreadInput,
): Promise<CallToolResult> => {
  const inferredFromCwd = input.project === undefined;
  const project = input.project ?? inferProject(deps);
  if (project === undefined) {
    throw new ValidationError('Provide a project or run inside a project directory.');
  }
  const branch = inferBranch(deps, input.branch, inferredFromCwd);

  const result = await deps.threads.startThread({
    source: 'agent',
    title: input.title,
    project,
    ...(input.note === undefined ? {} : { note: input.note }),
    ...(input.nextStep === undefined ? {} : { nextStep: input.nextStep }),
    ...(branch === undefined ? {} : { branch }),
    ...(input.setActive === undefined ? {} : { setActive: input.setActive }),
  });

  const payload: StartThreadOutput = {
    threadId: result.thread.id,
    projectId: result.thread.projectId,
    title: result.thread.title,
    status: result.thread.status,
    active: result.project.activeThreadId === result.thread.id,
    checkpointId: result.checkpoint?.id ?? null,
    branch: result.checkpoint?.branch ?? result.thread.latestBranch ?? null,
  };
  return textResult(JSON.stringify(payload, null, 2));
};

export const handleSwitchThread = async (
  deps: McpHandlerDeps,
  input: SwitchThreadInput,
): Promise<CallToolResult> => {
  const project = input.project ?? inferProject(deps);
  if (project === undefined) {
    throw new ValidationError('Provide a project or run inside a project directory.');
  }

  if (input.query === undefined) {
    const listed = await deps.threads.listOpenThreads({ project });
    const payload: SwitchThreadOutput = listed === null
      ? { kind: 'list', projectId: null, activeThreadId: null, threads: [] }
      : {
          kind: 'list',
          projectId: listed.project.id,
          activeThreadId: listed.activeThreadId,
          threads: listed.threads.map((thread) => toOpenSummary(thread, listed.activeThreadId)),
        };
    return textResult(JSON.stringify(payload, null, 2));
  }

  const switched = await deps.threads.switchThread({ project, query: input.query });
  if (switched.kind === 'switched') {
    const payload: SwitchThreadOutput = {
      kind: 'switched',
      projectId: switched.project.id,
      threadId: switched.thread.id,
      title: switched.thread.title,
      status: switched.thread.status,
    };
    return textResult(JSON.stringify(payload, null, 2));
  }
  if (switched.kind === 'ambiguous') {
    throw new ValidationError(
      `Multiple open threads match in project "${switched.project.id}": ${candidateSummary(switched.candidates)}`,
    );
  }
  const projectLabel = switched.project?.id ?? project;
  const suffix = switched.candidates.length === 0
    ? 'No open threads exist.'
    : `Open threads: ${candidateSummary(switched.candidates)}`;
  throw new ValidationError(`No open thread matched in project "${projectLabel}". ${suffix}`);
};

export const handleReadLogs = async (
  deps: McpHandlerDeps,
  input: ReadLogsInput,
): Promise<CallToolResult> => {
  if (input.active === true && input.status !== undefined) {
    throw new ValidationError('Use either active: true or status, not both.');
  }

  const statuses = input.status !== undefined
    ? [input.status]
    : (input.active ?? true) ? OPEN_STATUSES : ALL_STATUSES;

  const view = await buildReadView(
    deps.storage,
    {
      statuses,
      ...(input.project === undefined ? {} : { project: input.project }),
      limit: input.limit,
      includeArchived: input.includeArchived,
    },
    deps.now(),
  );

  return textResult(input.format === 'json' ? renderJson(view) : renderReadMarkdown(view, { fullIds: true }));
};

export const handleGetHandoff = async (
  deps: McpHandlerDeps,
  input: GetHandoffInput,
): Promise<CallToolResult> => {
  if (input.threadId !== undefined && input.project !== undefined) {
    throw new ValidationError('Use either threadId or project, not both.');
  }

  const target: HandoffTarget = input.threadId !== undefined
    ? { threadId: input.threadId }
    : input.project !== undefined
      ? { project: input.project }
      : { inferredProject: inferProject(deps) ?? null };

  const view = await buildHandoffView(deps.storage, target, { limit: input.limit }, deps.now());
  return textResult(input.format === 'json' ? renderJson(view) : view.markdown);
};
