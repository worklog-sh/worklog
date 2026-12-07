import { StorageError } from '../errors.js';
import type { Checkpoint, Thread } from '../types.js';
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
  if (value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new StorageError(`Stored column "${column}" has an unexpected type.`);
  }
  return value;
};

export const threadFromRow = (value: unknown): Thread => {
  if (!isRow(value)) {
    throw new StorageError('Stored thread row is malformed.');
  }
  const status = text(value, 'status');
  if (!isThreadStatus(status)) {
    throw new StorageError('Stored thread has an unrecognized status.');
  }
  const branch = optionalText(value, 'branch');

  return {
    id: text(value, 'id'),
    project: text(value, 'project'),
    title: text(value, 'title'),
    status,
    ...(branch === undefined ? {} : { branch }),
    createdAt: text(value, 'created_at'),
    updatedAt: text(value, 'updated_at'),
  };
};

export const checkpointFromRow = (value: unknown): Checkpoint => {
  if (!isRow(value)) {
    throw new StorageError('Stored checkpoint row is malformed.');
  }
  const source = text(value, 'source');
  const type = text(value, 'type');
  if (!isCheckpointSource(source) || !isCheckpointType(type)) {
    throw new StorageError('Stored checkpoint has an unrecognized source or type.');
  }
  const nextStep = optionalText(value, 'next_step');

  return {
    id: text(value, 'id'),
    threadId: text(value, 'thread_id'),
    source,
    type,
    summary: text(value, 'summary'),
    ...(nextStep === undefined ? {} : { nextStep }),
    createdAt: text(value, 'created_at'),
  };
};
