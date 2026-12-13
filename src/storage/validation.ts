import { ValidationError } from './errors.js';
import { isProjectKey } from './project-key.js';
import type {
  Checkpoint,
  CheckpointSource,
  CheckpointType,
  NewThread,
  Page,
  ProjectRef,
  RecordCheckpointCommand,
  Thread,
  ThreadFilter,
  ThreadStatus,
} from './types.js';

export const DEFAULT_PAGE_LIMIT = 100;
export const MAX_PAGE_LIMIT = 1000;
export const MAX_SUMMARY_LENGTH = 16_384;
export const MAX_NEXT_STEP_LENGTH = 8_192;
export const MAX_TITLE_LENGTH = 512;
export const MAX_DISPLAY_NAME_LENGTH = 256;
export const MAX_REMOTE_URL_LENGTH = 2_048;
export const MAX_BRANCH_LENGTH = 255;

export const THREAD_STATUSES: readonly ThreadStatus[] = ['in_progress', 'blocked', 'completed'];
export const OPEN_THREAD_STATUSES: readonly ThreadStatus[] = ['in_progress', 'blocked'];
export const CHECKPOINT_SOURCES: readonly CheckpointSource[] = ['git', 'agent', 'manual'];
export const CHECKPOINT_TYPES: readonly CheckpointType[] = [
  'start',
  'progress',
  'blocked',
  'decision',
  'handoff',
  'completed',
];

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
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

export const validateId = (value: unknown, name: string): void => {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new ValidationError(`${name} must be 1-128 characters of letters, digits, ".", "_", ":" or "-".`);
  }
};

const requireText = (value: unknown, name: string, maxLength: number): void => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${name} must be a non-empty string.`);
  }
  if (value.length > maxLength) {
    throw new ValidationError(`${name} exceeds the maximum length of ${maxLength} characters.`);
  }
};

const requireOptionalString = (value: unknown, name: string, maxLength: number): void => {
  if (value !== undefined && typeof value !== 'string') {
    throw new ValidationError(`${name} must be a string.`);
  }
  if (typeof value === 'string' && value.length > maxLength) {
    throw new ValidationError(`${name} exceeds the maximum length of ${maxLength} characters.`);
  }
};

export const validateProjectKey = (value: unknown, name: string): void => {
  if (!isProjectKey(value)) {
    throw new ValidationError(`${name} must be a normalized project key.`);
  }
};

export const validateProjectRef = (ref: ProjectRef): void => {
  validateProjectKey(ref.key, 'ProjectRef.key');
  requireText(ref.displayName, 'ProjectRef.displayName', MAX_DISPLAY_NAME_LENGTH);
  requireOptionalString(ref.remoteUrl, 'ProjectRef.remoteUrl', MAX_REMOTE_URL_LENGTH);
};

export const validateNewThread = (thread: NewThread): void => {
  validateId(thread.id, 'Thread.id');
  validateProjectKey(thread.projectId, 'Thread.projectId');
  requireText(thread.title, 'Thread.title', MAX_TITLE_LENGTH);
  requireOptionalString(thread.latestBranch, 'Thread.latestBranch', MAX_BRANCH_LENGTH);
  timestampValue(thread.createdAt, 'Thread.createdAt');
};

export const validateCheckpointFields = (checkpoint: Omit<Checkpoint, 'threadId'>): number => {
  validateId(checkpoint.id, 'Checkpoint.id');
  requireText(checkpoint.summary, 'Checkpoint.summary', MAX_SUMMARY_LENGTH);
  requireOptionalString(checkpoint.nextStep, 'Checkpoint.nextStep', MAX_NEXT_STEP_LENGTH);
  requireOptionalString(checkpoint.branch, 'Checkpoint.branch', MAX_BRANCH_LENGTH);
  if (!isCheckpointSource(checkpoint.source)) {
    throw new ValidationError('Checkpoint.source is not a supported source.');
  }
  if (!isCheckpointType(checkpoint.type)) {
    throw new ValidationError('Checkpoint.type is not a supported type.');
  }
  return timestampValue(checkpoint.createdAt, 'Checkpoint.createdAt');
};

/** Status implied by a checkpoint type, or null when the type keeps the current status. */
export const statusForType = (type: CheckpointType): ThreadStatus | null => {
  switch (type) {
    case 'start':
    case 'progress':
      return 'in_progress';
    case 'blocked':
      return 'blocked';
    case 'completed':
      return 'completed';
    case 'decision':
    case 'handoff':
      return null;
  }
};

export const validateRecordCommand = (command: RecordCheckpointCommand): void => {
  validateCheckpointFields(command.checkpoint);
  if (command.status !== undefined) {
    if (!isThreadStatus(command.status)) {
      throw new ValidationError('RecordCheckpointCommand.status is not a supported status.');
    }
    const implied = statusForType(command.checkpoint.type);
    if (implied !== null && implied !== command.status) {
      throw new ValidationError('Checkpoint type and status disagree.');
    }
  }

  const { target } = command;
  if (target.kind === 'thread') {
    validateId(target.threadId, 'target.threadId');
  } else if (target.kind === 'resolve') {
    validateProjectRef(target.project);
    validateId(target.newThread.id, 'target.newThread.id');
    requireText(target.newThread.title, 'target.newThread.title', MAX_TITLE_LENGTH);
  } else {
    throw new ValidationError('RecordCheckpointCommand.target is not supported.');
  }
};

export const validatePagination = (filter: Page): { limit: number; offset: number } => {
  const requestedLimit = filter.limit ?? DEFAULT_PAGE_LIMIT;
  const offset = filter.offset ?? 0;

  if (!Number.isInteger(requestedLimit) || requestedLimit < 0) {
    throw new ValidationError('Filter limit must be a non-negative integer.');
  }

  if (!Number.isInteger(offset) || offset < 0) {
    throw new ValidationError('Filter offset must be a non-negative integer.');
  }

  return {
    limit: Math.min(requestedLimit, MAX_PAGE_LIMIT),
    offset,
  };
};

export const validateThreadFilter = (filter: ThreadFilter): void => {
  if (filter.updatedSince !== undefined) {
    timestampValue(filter.updatedSince, 'ThreadFilter.updatedSince');
  }
  if (filter.updatedBefore !== undefined) {
    timestampValue(filter.updatedBefore, 'ThreadFilter.updatedBefore');
  }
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
