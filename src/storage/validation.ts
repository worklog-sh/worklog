import { ValidationError } from './errors.js';
import type {
  Checkpoint,
  CheckpointFilter,
  CheckpointSource,
  CheckpointType,
  Thread,
  ThreadStatus,
} from './types.js';

export const DEFAULT_CHECKPOINT_LIMIT = 100;
export const MAX_CHECKPOINT_LIMIT = 1000;

export const THREAD_STATUSES: readonly ThreadStatus[] = [
  'active',
  'blocked',
  'paused',
  'finished',
  'archived',
];
export const CHECKPOINT_SOURCES: readonly CheckpointSource[] = ['git', 'agent', 'manual'];
export const CHECKPOINT_TYPES: readonly CheckpointType[] = [
  'start',
  'progress',
  'blocked',
  'decision',
  'handoff',
  'finished',
];

const ISO_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => {
  return values.some((candidate) => candidate === value);
};

export const isThreadStatus = (value: unknown): value is ThreadStatus => {
  return isOneOf(THREAD_STATUSES, value);
};

export const isCheckpointSource = (value: unknown): value is CheckpointSource => {
  return isOneOf(CHECKPOINT_SOURCES, value);
};

export const isCheckpointType = (value: unknown): value is CheckpointType => {
  return isOneOf(CHECKPOINT_TYPES, value);
};

export const timestampValue = (value: string, name: string): number => {
  if (typeof value !== 'string' || !ISO_UTC_TIMESTAMP.test(value)) {
    throw new ValidationError(`${name} must be an ISO-8601 UTC timestamp.`);
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) {
    throw new ValidationError(`${name} must be a valid ISO-8601 UTC timestamp.`);
  }

  return timestamp;
};

const requireString = (value: unknown, name: string): void => {
  if (typeof value !== 'string') {
    throw new ValidationError(`${name} must be a string.`);
  }
};

const requireOptionalString = (value: unknown, name: string): void => {
  if (value !== undefined) {
    requireString(value, name);
  }
};

export const validateThread = (thread: Thread): void => {
  requireString(thread.id, 'Thread.id');
  requireString(thread.project, 'Thread.project');
  requireString(thread.title, 'Thread.title');
  requireOptionalString(thread.branch, 'Thread.branch');
  if (!isThreadStatus(thread.status)) {
    throw new ValidationError('Thread.status is not a supported status.');
  }
  timestampValue(thread.createdAt, 'Thread.createdAt');
  timestampValue(thread.updatedAt, 'Thread.updatedAt');
};

export const validateCheckpoint = (checkpoint: Checkpoint): number => {
  requireString(checkpoint.id, 'Checkpoint.id');
  requireString(checkpoint.threadId, 'Checkpoint.threadId');
  requireString(checkpoint.summary, 'Checkpoint.summary');
  requireOptionalString(checkpoint.nextStep, 'Checkpoint.nextStep');
  if (!isCheckpointSource(checkpoint.source)) {
    throw new ValidationError('Checkpoint.source is not a supported source.');
  }
  if (!isCheckpointType(checkpoint.type)) {
    throw new ValidationError('Checkpoint.type is not a supported type.');
  }
  return timestampValue(checkpoint.createdAt, 'Checkpoint.createdAt');
};

export const validatePagination = (filter: CheckpointFilter): {
  limit: number;
  offset: number;
} => {
  const requestedLimit = filter.limit ?? DEFAULT_CHECKPOINT_LIMIT;
  const offset = filter.offset ?? 0;

  if (!Number.isInteger(requestedLimit) || requestedLimit < 0) {
    throw new ValidationError('CheckpointFilter.limit must be a non-negative integer.');
  }

  if (!Number.isInteger(offset) || offset < 0) {
    throw new ValidationError('CheckpointFilter.offset must be a non-negative integer.');
  }

  return {
    limit: Math.min(requestedLimit, MAX_CHECKPOINT_LIMIT),
    offset,
  };
};

/** Normalizes a single-or-array filter to a de-duplicated, order-stable list. */
export const normalizeFilterValues = <T extends string>(
  value: T | readonly T[] | undefined,
): readonly T[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const values: readonly T[] = typeof value === 'string' ? [value] : value;
  return [...new Set(values)];
};

export const nextThreadStatus = (
  currentStatus: ThreadStatus,
  checkpointType: CheckpointType,
): ThreadStatus => {
  switch (checkpointType) {
    case 'start':
    case 'progress':
      return 'active';
    case 'blocked':
      return 'blocked';
    case 'finished':
      return 'finished';
    case 'decision':
    case 'handoff':
      return currentStatus;
  }
};

/** Code-unit comparison, matching SQLite's BINARY collation for ASCII IDs. */
export const compareIds = (left: string, right: string): number => {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
};

/** Thread ordering shared by every adapter: most recently updated first, then ID. */
export const compareThreads = (left: Thread, right: Thread): number => {
  return compareIds(right.updatedAt, left.updatedAt) || compareIds(left.id, right.id);
};
