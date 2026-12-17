import { z } from 'zod';
import {
  MAX_BRANCH_LENGTH,
  MAX_NEXT_STEP_LENGTH,
  MAX_REMOTE_URL_LENGTH,
  MAX_SUMMARY_LENGTH,
  MAX_TITLE_LENGTH,
  type ThreadStatus,
} from '../storage/contracts.js';

const THREAD_STATUS_VALUES = ['in_progress', 'blocked', 'completed'] as const;
const CHECKPOINT_TYPE_VALUES = ['start', 'progress', 'blocked', 'decision', 'handoff', 'completed'] as const;
const FORMAT_VALUES = ['markdown', 'json'] as const;

export const MCP_READ_DEFAULT_LIMIT = 20;
export const MCP_READ_MAX_LIMIT = 100;
export const MCP_HANDOFF_DEFAULT_LIMIT = 5;
export const MCP_HANDOFF_MAX_LIMIT = 20;

export const MISSING_THREAD_ID_MESSAGE =
  'threadId is required for log_checkpoint. Call start_thread (for a new task) or read_logs (to find an existing open thread) first, then pass that exact threadId.';

const MAX_ID_LENGTH = 128;

const nonEmptyString = (maxLength: number) => z.string().trim().min(1).max(maxLength);

const requiredThreadId = z
  .string({ error: MISSING_THREAD_ID_MESSAGE })
  .trim()
  .min(1, { error: MISSING_THREAD_ID_MESSAGE })
  .max(MAX_ID_LENGTH);

export const LOG_CHECKPOINT_INPUT_SHAPE = {
  threadId: requiredThreadId.describe('Required existing thread ID returned by start_thread, read_logs, or get_handoff.'),
  summary: nonEmptyString(MAX_SUMMARY_LENGTH).describe('Concise summary of what happened.'),
  project: nonEmptyString(MAX_REMOTE_URL_LENGTH).optional().describe('Optional project name, path, or git remote verified against the thread project.'),
  status: z.enum(THREAD_STATUS_VALUES).optional().describe('Target thread status (default: in_progress). Pass "completed" when a task or branch merge finishes.'),
  nextStep: nonEmptyString(MAX_NEXT_STEP_LENGTH).optional().describe('Explicit next action for handoff.'),
  type: z.enum(CHECKPOINT_TYPE_VALUES).optional().describe('Checkpoint kind: start, progress, blocked, decision, handoff, or completed.'),
  branch: nonEmptyString(MAX_BRANCH_LENGTH).optional().describe('Optional Git branch metadata (auto-detected from .git/HEAD when cwd matches the thread project).'),
};

export const START_THREAD_INPUT_SHAPE = {
  title: nonEmptyString(MAX_TITLE_LENGTH).describe('Short human-readable task or user-story title.'),
  project: nonEmptyString(MAX_REMOTE_URL_LENGTH).optional().describe('Project name, path, or git remote; inferred from cwd/config if omitted.'),
  note: nonEmptyString(MAX_SUMMARY_LENGTH).optional().describe('Optional initial checkpoint summary.'),
  nextStep: nonEmptyString(MAX_NEXT_STEP_LENGTH).optional().describe('Optional initial next step for handoff.'),
  branch: nonEmptyString(MAX_BRANCH_LENGTH).optional().describe('Optional Git branch metadata (auto-detected from .git/HEAD if omitted).'),
  setActive: z.boolean().optional().describe('Set the new thread as the project active thread (default: true). Pass false in concurrent sessions to avoid shifting the active pointer; always pass the returned threadId to log_checkpoint.'),
};

export const SWITCH_THREAD_INPUT_SHAPE = {
  query: nonEmptyString(MAX_TITLE_LENGTH).optional().describe('Thread ID, ID prefix, or case-insensitive title substring. Omit to list open threads.'),
  project: nonEmptyString(MAX_REMOTE_URL_LENGTH).optional().describe('Project name, path, or git remote; inferred from cwd/config if omitted.'),
};

export const READ_LOGS_INPUT_SHAPE = {
  active: z.boolean().optional().describe('Only open threads (in_progress, blocked). Defaults to true when status is omitted.'),
  project: nonEmptyString(MAX_REMOTE_URL_LENGTH).optional().describe('Filter to one project name, path, or remote.'),
  status: z.enum(THREAD_STATUS_VALUES).optional().describe('Filter to one status; cannot be combined with active: true.'),
  limit: z.number().int().min(1).max(MCP_READ_MAX_LIMIT).default(MCP_READ_DEFAULT_LIMIT).describe('Max threads to return (1..100, default 20).'),
  includeArchived: z.boolean().default(false).describe('Include archived completed threads.'),
  format: z.enum(FORMAT_VALUES).default('markdown').describe('Output format: markdown or json.'),
};

export const GET_HANDOFF_INPUT_SHAPE = {
  threadId: nonEmptyString(MAX_ID_LENGTH).optional().describe('Target a specific thread UUID.'),
  project: nonEmptyString(MAX_REMOTE_URL_LENGTH).optional().describe('Target the active (or newest open) thread in this project.'),
  limit: z.number().int().min(1).max(MCP_HANDOFF_MAX_LIMIT).default(MCP_HANDOFF_DEFAULT_LIMIT).describe('Recent checkpoints to include (1..20, default 5).'),
  format: z.enum(FORMAT_VALUES).default('markdown').describe('Output format: markdown or json.'),
};

export const logCheckpointInputSchema = z.object(LOG_CHECKPOINT_INPUT_SHAPE);
export const startThreadInputSchema = z.object(START_THREAD_INPUT_SHAPE);
export const switchThreadInputSchema = z.object(SWITCH_THREAD_INPUT_SHAPE);
export const readLogsInputSchema = z.object(READ_LOGS_INPUT_SHAPE);
export const getHandoffInputSchema = z.object(GET_HANDOFF_INPUT_SHAPE);

export type LogCheckpointInput = z.infer<typeof logCheckpointInputSchema>;
export type StartThreadInput = z.infer<typeof startThreadInputSchema>;
export type SwitchThreadInput = z.infer<typeof switchThreadInputSchema>;
export type ReadLogsInput = z.infer<typeof readLogsInputSchema>;
export type GetHandoffInput = z.infer<typeof getHandoffInputSchema>;

export type LogCheckpointOutput = {
  readonly threadId: string;
  readonly checkpointId: string;
  readonly projectId: string;
  readonly title: string;
  readonly status: ThreadStatus;
  readonly branch: string | null;
  readonly threadCreated: boolean;
  readonly reopened: boolean;
  readonly activeThreadCleared: boolean;
};

export type StartThreadOutput = {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly status: ThreadStatus;
  readonly active: boolean;
  readonly checkpointId: string | null;
  readonly branch: string | null;
};

export type OpenThreadSummary = {
  readonly threadId: string;
  readonly title: string;
  readonly status: ThreadStatus;
  readonly active: boolean;
  readonly branch: string | null;
  readonly updatedAt: string;
};

export type SwitchThreadOutput =
  | {
      readonly kind: 'list';
      readonly projectId: string | null;
      readonly activeThreadId: string | null;
      readonly threads: readonly OpenThreadSummary[];
    }
  | {
      readonly kind: 'switched';
      readonly projectId: string;
      readonly threadId: string;
      readonly title: string;
      readonly status: ThreadStatus;
    };
