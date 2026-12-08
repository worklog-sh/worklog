import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { WorkLogConfig } from '../core/config/index.js';
import type { ThreadService } from '../core/thread-service.js';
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
import { ValidationError } from '../storage/errors.js';
import type {
  GetHandoffInput,
  LogCheckpointInput,
  LogCheckpointOutput,
  ReadLogsInput,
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

export const handleLogCheckpoint = async (
  deps: McpHandlerDeps,
  input: LogCheckpointInput,
): Promise<CallToolResult> => {
  const project = input.threadId === undefined ? (input.project ?? inferProject(deps)) : undefined;
  if (input.threadId === undefined && project === undefined) {
    throw new ValidationError('Provide a project or threadId, or run inside a project directory.');
  }

  const result = await deps.threads.record({
    source: 'agent',
    summary: input.summary,
    status: input.status ?? 'in_progress',
    ...(input.nextStep === undefined ? {} : { nextStep: input.nextStep }),
    ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
    ...(project === undefined ? {} : { project }),
    ...(input.type === undefined ? {} : { type: input.type }),
    ...(input.branch === undefined ? {} : { branch: input.branch }),
  });

  const payload: LogCheckpointOutput = {
    threadId: result.thread.id,
    checkpointId: result.checkpoint.id,
    projectId: result.thread.projectId,
    status: result.thread.status,
    threadCreated: result.threadCreated,
    reopened: result.reopened,
  };
  return textResult(JSON.stringify(payload, null, 2));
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
