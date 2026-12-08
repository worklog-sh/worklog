import { z } from 'zod';
import type { ThreadStatus } from '../storage/types.js';

const THREAD_STATUS_VALUES = ['in_progress', 'blocked', 'completed'] as const;
const CHECKPOINT_TYPE_VALUES = ['start', 'progress', 'blocked', 'decision', 'handoff', 'completed'] as const;
const FORMAT_VALUES = ['markdown', 'json'] as const;

export const MCP_READ_DEFAULT_LIMIT = 20;
export const MCP_READ_MAX_LIMIT = 100;
export const MCP_HANDOFF_DEFAULT_LIMIT = 5;
export const MCP_HANDOFF_MAX_LIMIT = 20;

const nonEmptyString = () => z.string().trim().min(1);

export const LOG_CHECKPOINT_INPUT_SHAPE = {
  summary: nonEmptyString().describe('Concise summary of what happened.'),
  project: nonEmptyString().optional().describe('Project name, path, or git remote; inferred from cwd/config if omitted.'),
  status: z.enum(THREAD_STATUS_VALUES).optional().describe('Target thread status (default: in_progress).'),
  nextStep: nonEmptyString().optional().describe('Explicit next action for handoff.'),
  threadId: nonEmptyString().optional().describe('Existing thread UUID to append to.'),
  type: z.enum(CHECKPOINT_TYPE_VALUES).optional().describe('Checkpoint kind: start, progress, blocked, decision, handoff, or completed.'),
  branch: nonEmptyString().optional().describe('Optional Git branch for thread resolution.'),
};

export const READ_LOGS_INPUT_SHAPE = {
  active: z.boolean().optional().describe('Only open threads (in_progress, blocked). Defaults to true when status is omitted.'),
  project: nonEmptyString().optional().describe('Filter to one project name, path, or remote.'),
  status: z.enum(THREAD_STATUS_VALUES).optional().describe('Filter to one status; cannot be combined with active: true.'),
  limit: z.number().int().min(1).max(MCP_READ_MAX_LIMIT).default(MCP_READ_DEFAULT_LIMIT).describe('Max threads to return (1..100, default 20).'),
  includeArchived: z.boolean().default(false).describe('Include archived completed threads.'),
  format: z.enum(FORMAT_VALUES).default('markdown').describe('Output format: markdown or json.'),
};

export const GET_HANDOFF_INPUT_SHAPE = {
  threadId: nonEmptyString().optional().describe('Target a specific thread UUID.'),
  project: nonEmptyString().optional().describe('Target newest open thread in this project.'),
  limit: z.number().int().min(1).max(MCP_HANDOFF_MAX_LIMIT).default(MCP_HANDOFF_DEFAULT_LIMIT).describe('Recent checkpoints to include (1..20, default 5).'),
  format: z.enum(FORMAT_VALUES).default('markdown').describe('Output format: markdown or json.'),
};

export const logCheckpointInputSchema = z.object(LOG_CHECKPOINT_INPUT_SHAPE);
export const readLogsInputSchema = z.object(READ_LOGS_INPUT_SHAPE);
export const getHandoffInputSchema = z.object(GET_HANDOFF_INPUT_SHAPE);

export type LogCheckpointInput = z.infer<typeof logCheckpointInputSchema>;
export type ReadLogsInput = z.infer<typeof readLogsInputSchema>;
export type GetHandoffInput = z.infer<typeof getHandoffInputSchema>;

export type LogCheckpointOutput = {
  readonly threadId: string;
  readonly checkpointId: string;
  readonly projectId: string;
  readonly status: ThreadStatus;
  readonly threadCreated: boolean;
  readonly reopened: boolean;
};
