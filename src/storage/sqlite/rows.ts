import { StorageError } from '../errors.js';
import type { Checkpoint, Project, Thread } from '../types.js';
import { isCheckpointSource, isCheckpointType, isThreadStatus } from '../validation.js';

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null;

const text = (row: Row, column: string): string => {
  const value = row[column];
  if (typeof value !== 'string') {
    throw new StorageError(`Stored column "${column}" has an unexpected type.`);
  }
  return value;
};

const optionalText = (row: Row, column: string): string | undefined => {
  const value = row[column];
  if (value === null || value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new StorageError(`Stored column "${column}" has an unexpected type.`);
  }
  return value;
};

/** Spreads { [key]: value } only when value is defined, keeping absent fields absent. */
const optional = <K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> => {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
};

export const projectFromRow = (value: unknown): Project => {
  if (!isRow(value)) {
    throw new StorageError('Stored project row is malformed.');
  }
  return {
    id: text(value, 'id'),
    displayName: text(value, 'display_name'),
    ...optional('remoteUrl', optionalText(value, 'remote_url')),
    activeThreadId: optionalText(value, 'active_thread_id') ?? null,
    createdAt: text(value, 'created_at'),
  };
};

export const threadFromRow = (value: unknown): Thread => {
  if (!isRow(value)) {
    throw new StorageError('Stored thread row is malformed.');
  }
  const status = text(value, 'status');
  if (!isThreadStatus(status)) {
    throw new StorageError('Stored thread has an unrecognized status.');
  }

  return {
    id: text(value, 'id'),
    projectId: text(value, 'project_id'),
    title: optionalText(value, 'title') ?? '',
    status,
    ...optional('latestBranch', optionalText(value, 'latest_branch')),
    ...optional('latestCheckpointId', optionalText(value, 'latest_checkpoint_id')),
    ...optional('latestSummary', optionalText(value, 'latest_summary')),
    ...optional('latestNextStep', optionalText(value, 'latest_next_step')),
    createdAt: text(value, 'created_at'),
    updatedAt: text(value, 'updated_at'),
    ...optional('completedAt', optionalText(value, 'completed_at')),
    ...optional('archivedAt', optionalText(value, 'archived_at')),
  };
};

/** Positional parameters matching THREAD_COLUMNS (INSERT_THREAD_SQL). */
export const threadParams = (thread: Thread): (string | null)[] => [
  thread.id,
  thread.projectId,
  thread.title,
  thread.latestBranch ?? null,
  thread.status,
  thread.latestCheckpointId ?? null,
  thread.latestSummary ?? null,
  thread.latestNextStep ?? null,
  thread.createdAt,
  thread.updatedAt,
  thread.completedAt ?? null,
  thread.archivedAt ?? null,
];

/** Positional parameters for UPDATE_THREAD_SQL. */
export const threadUpdateParams = (thread: Thread): (string | null)[] => [
  thread.title,
  thread.latestBranch ?? null,
  thread.status,
  thread.latestCheckpointId ?? null,
  thread.latestSummary ?? null,
  thread.latestNextStep ?? null,
  thread.updatedAt,
  thread.completedAt ?? null,
  thread.archivedAt ?? null,
  thread.id,
];

export const checkpointFromRow = (value: unknown): Checkpoint => {
  if (!isRow(value)) {
    throw new StorageError('Stored checkpoint row is malformed.');
  }
  const source = text(value, 'source');
  const type = text(value, 'type');
  if (!isCheckpointSource(source) || !isCheckpointType(type)) {
    throw new StorageError('Stored checkpoint has an unrecognized source or type.');
  }

  return {
    id: text(value, 'id'),
    threadId: text(value, 'thread_id'),
    source,
    type,
    summary: text(value, 'summary'),
    ...optional('nextStep', optionalText(value, 'next_step')),
    ...optional('branch', optionalText(value, 'branch')),
    createdAt: text(value, 'created_at'),
  };
};
