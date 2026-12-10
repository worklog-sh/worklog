import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { WorkLogConfig } from '../core/config/index.js';
import { readGitBranch } from '../core/git-branch.js';
import { displayTitle, type ThreadService } from '../core/thread-service.js';
import {
  ALL_STATUSES,
  buildHandoffView,
  buildReadView,
  inferProjectFromCwd,
  OPEN_STATUSES,
  type ReadTextFile,
  renderJson,
  renderReadMarkdown,
  type HandoffTarget,
  type ViewStorage,
} from '../core/views/index.js';
import { shortId } from '../core/views/time.js';
import { ValidationError } from '../storage/errors.js';
import type { Thread } from '../storage/types.js';
import type {
  GetHandoffInput,
  LogCheckpointInput,
  LogCheckpointOutput,
  OpenThreadSummary,
  ReadLogsInput,
  StartThreadInput,
  StartThreadOutput,
  SwitchThreadInput,
  SwitchThreadOutput,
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

const inferBranch = (deps: McpHandlerDeps, explicit: string | undefined, inferredFromCwd: boolean): string | undefined => {
  if (explicit !== undefined) {
    return explicit;
  }
  return inferredFromCwd ? (readGitBranch(deps.cwd, deps.readFile) ?? undefined) : undefined;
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
  const inferredFromCwd = input.threadId === undefined && input.project === undefined;
  const project = input.threadId === undefined ? (input.project ?? inferProject(deps)) : undefined;
  if (input.threadId === undefined && project === undefined) {
    throw new ValidationError('Provide a project or threadId, or run inside a project directory.');
  }
  const branch = inferBranch(deps, input.branch, inferredFromCwd);

  const result = await deps.threads.record({
    source: 'agent',
    summary: input.summary,
    status: input.status ?? 'in_progress',
    ...(input.nextStep === undefined ? {} : { nextStep: input.nextStep }),
    ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
    ...(project === undefined ? {} : { project }),
    ...(input.title === undefined ? {} : { title: input.title }),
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
  });

  const payload: StartThreadOutput = {
    threadId: result.thread.id,
    projectId: result.thread.projectId,
    title: result.thread.title,
    status: result.thread.status,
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

  return textResult(input.format === 'json' ? renderJson(view) : renderReadMarkdown(view));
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
