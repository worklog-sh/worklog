import { randomUUID } from 'node:crypto';
import type { StorageAdapter } from '../storage/adapter.js';
import { ValidationError } from '../storage/errors.js';
import { normalizeProjectKey, projectDisplayName, stripUrlCredentials } from '../storage/project-key.js';
import type {
  CheckpointSource,
  CheckpointType,
  RecordCheckpointCommand,
  RecordCheckpointResult,
  ThreadStatus,
} from '../storage/types.js';
import { redactWithReport, type RedactionOptions } from './redaction/index.js';

const TITLE_MAX_LENGTH = 80;

/** Raw capture from a CLI, hook, or MCP tool; redacted and normalized before storage. */
export type RecordInput = {
  source: CheckpointSource;
  summary: string;
  nextStep?: string;
  type?: CheckpointType;
  status?: ThreadStatus;
  /** Appends to this thread; otherwise the thread is resolved from project and branch. */
  threadId?: string;
  /** Any project name, path, or remote; normalized to a project key. */
  project?: string;
  /** Preferred over project for the key when present. */
  remoteUrl?: string;
  branch?: string;
  /** Title for a new thread; defaults to the start of the summary. */
  title?: string;
  /** Deterministic checkpoint ID (e.g. `git-commit-<sha>`) so retries dedupe; defaults to a UUID. */
  id?: string;
  /** Canonical ISO UTC event time; defaults to now. */
  createdAt?: string;
};

export type ThreadServiceOptions = {
  storage: Pick<StorageAdapter, 'recordCheckpoint'>;
  now?: () => Date;
  newId?: () => string;
  redaction?: RedactionOptions;
};

export type RecordResult = RecordCheckpointResult & {
  readonly redactedRules?: readonly string[];
};

export type ThreadService = {
  record(input: RecordInput): Promise<RecordResult>;
};

const DEFAULT_TYPE_FOR_STATUS: Record<ThreadStatus, CheckpointType> = {
  in_progress: 'progress',
  blocked: 'blocked',
  completed: 'completed',
};

const defaultTitle = (summary: string): string => {
  return summary.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX_LENGTH);
};

const buildRecordCommand = (
  input: RecordInput,
  context: { id: string; threadId: string; createdAt: string; redaction?: RedactionOptions },
): { command: RecordCheckpointCommand; redactedRules: readonly string[] } => {
  const matchedRules = new Set<string>();
  const redact = (text: string): string => {
    const report = redactWithReport(text, context.redaction);
    for (const ruleId of report.ruleIds) {
      matchedRules.add(ruleId);
    }
    return report.text;
  };

  const summary = redact(input.summary);
  const rawNextStep = input.nextStep?.trim();
  const nextStep = rawNextStep === undefined || rawNextStep === '' ? undefined : redact(rawNextStep);
  const type = input.type ?? (input.status === undefined ? 'progress' : DEFAULT_TYPE_FOR_STATUS[input.status]);

  const checkpoint = {
    id: context.id,
    source: input.source,
    type,
    summary,
    ...(nextStep === undefined ? {} : { nextStep }),
    createdAt: context.createdAt,
  };
  const status = input.status === undefined ? {} : { status: input.status };

  if (input.threadId !== undefined) {
    return {
      command: { checkpoint, ...status, target: { kind: 'thread', threadId: input.threadId } },
      redactedRules: [...matchedRules],
    };
  }

  const remoteUrl = input.remoteUrl === undefined ? undefined : stripUrlCredentials(input.remoteUrl);
  const rawProject = remoteUrl ?? input.project;
  if (rawProject === undefined) {
    throw new ValidationError('A project or remote URL is required when no thread ID is given.');
  }
  const key = normalizeProjectKey(rawProject);
  const displayName = projectDisplayName(input.project ?? rawProject, key);
  const title = input.title === undefined ? defaultTitle(summary) : redact(input.title);
  return {
    command: {
      checkpoint,
      ...status,
      target: {
        kind: 'resolve',
        project: {
          key,
          displayName,
          ...(remoteUrl === undefined ? {} : { remoteUrl }),
        },
        ...(input.branch === undefined ? {} : { branch: input.branch }),
        newThread: {
          id: context.threadId,
          title,
        },
      },
    },
    redactedRules: [...matchedRules],
  };
};

/** Pure mapping from capture input to a storage command; redacts all free text. */
export const toRecordCommand = (
  input: RecordInput,
  context: { id: string; threadId: string; createdAt: string; redaction?: RedactionOptions },
): RecordCheckpointCommand => buildRecordCommand(input, context).command;

export const createThreadService = (options: ThreadServiceOptions): ThreadService => {
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  return {
    async record(input) {
      const { command, redactedRules } = buildRecordCommand(input, {
        id: input.id ?? newId(),
        threadId: newId(),
        createdAt: input.createdAt ?? now().toISOString(),
        ...(options.redaction === undefined ? {} : { redaction: options.redaction }),
      });
      const result = await options.storage.recordCheckpoint(command);
      return redactedRules.length === 0 ? result : { ...result, redactedRules };
    },
  };
};
