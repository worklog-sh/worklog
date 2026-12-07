import type { StorageAdapter } from './adapter.js';
import {
  ConflictError,
  ConnectionError,
  NotFoundError,
  ValidationError,
} from './errors.js';
import type {
  Checkpoint,
  CheckpointFilter,
  CheckpointSource,
  CheckpointType,
  Thread,
  ThreadFilter,
  ThreadStatus,
} from './types.js';

const DEFAULT_CHECKPOINT_LIMIT = 100;
const MAX_CHECKPOINT_LIMIT = 1000;
const ISO_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const clone = <T>(value: T): T => {
  try {
    return structuredClone(value);
  } catch (cause) {
    throw new ValidationError('Storage values must be structured-cloneable.', { cause });
  }
};

const matchesValue = <T extends string>(
  filter: T | readonly T[] | undefined,
  value: T,
): boolean => {
  if (filter === undefined) {
    return true;
  }

  return Array.isArray(filter) ? filter.includes(value) : filter === value;
};

const timestampValue = (value: string, name: string): number => {
  if (!ISO_UTC_TIMESTAMP.test(value)) {
    throw new ValidationError(`${name} must be an ISO-8601 UTC timestamp.`);
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) {
    throw new ValidationError(`${name} must be a valid ISO-8601 UTC timestamp.`);
  }

  return timestamp;
};

const validateThread = (thread: Thread): void => {
  timestampValue(thread.createdAt, 'Thread.createdAt');
  timestampValue(thread.updatedAt, 'Thread.updatedAt');
};

const validateCheckpoint = (checkpoint: Checkpoint): number => {
  return timestampValue(checkpoint.createdAt, 'Checkpoint.createdAt');
};

const matchesThreadFilter = (thread: Thread, filter: ThreadFilter): boolean => {
  return (
    matchesValue<ThreadStatus>(filter.status, thread.status) &&
    (filter.project === undefined || thread.project === filter.project) &&
    (filter.branch === undefined || thread.branch === filter.branch)
  );
};

const validatePagination = (filter: CheckpointFilter): {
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

const matchesCheckpointFilter = (
  checkpoint: Checkpoint,
  filter: CheckpointFilter,
): boolean => {
  if (filter.threadId !== undefined && checkpoint.threadId !== filter.threadId) {
    return false;
  }

  if (!matchesValue<CheckpointSource>(filter.source, checkpoint.source)) {
    return false;
  }

  if (!matchesValue<CheckpointType>(filter.type, checkpoint.type)) {
    return false;
  }

  const createdAt = timestampValue(checkpoint.createdAt, 'Checkpoint.createdAt');
  if (
    filter.since !== undefined &&
    createdAt < timestampValue(filter.since, 'CheckpointFilter.since')
  ) {
    return false;
  }

  if (
    filter.until !== undefined &&
    createdAt > timestampValue(filter.until, 'CheckpointFilter.until')
  ) {
    return false;
  }

  return true;
};

const nextThreadStatus = (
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

export class InMemoryStorageAdapter implements StorageAdapter {
  readonly kind = 'memory';

  private readonly threads = new Map<string, Thread>();

  private readonly checkpoints = new Map<string, Checkpoint>();

  private initialized = false;

  async init(): Promise<void> {
    this.initialized = true;
  }

  async close(): Promise<void> {
    this.initialized = false;
  }

  async upsertThread(thread: Thread): Promise<Thread> {
    this.assertInitialized();
    validateThread(thread);

    const existing = this.threads.get(thread.id);
    const storedThread = clone({
      ...thread,
      createdAt: existing?.createdAt ?? thread.createdAt,
    });

    this.threads.set(storedThread.id, storedThread);
    return clone(storedThread);
  }

  async getThreadById(id: string): Promise<Thread | null> {
    this.assertInitialized();
    const thread = this.threads.get(id);
    return thread === undefined ? null : clone(thread);
  }

  async listThreads(filter: ThreadFilter = {}): Promise<Thread[]> {
    this.assertInitialized();
    return [...this.threads.values()]
      .filter((thread) => matchesThreadFilter(thread, filter))
      .map((thread) => clone(thread));
  }

  async archiveFinishedThreads(before: string): Promise<number> {
    this.assertInitialized();
    const cutoff = timestampValue(before, 'archive cutoff');
    let archivedCount = 0;

    for (const thread of this.threads.values()) {
      if (
        thread.status === 'finished' &&
        timestampValue(thread.updatedAt, 'Thread.updatedAt') < cutoff
      ) {
        this.threads.set(thread.id, { ...thread, status: 'archived' });
        archivedCount += 1;
      }
    }

    return archivedCount;
  }

  async appendCheckpoint(checkpoint: Checkpoint): Promise<Checkpoint> {
    this.assertInitialized();
    const checkpointTimestamp = validateCheckpoint(checkpoint);

    if (this.checkpoints.has(checkpoint.id)) {
      throw new ConflictError(`Checkpoint "${checkpoint.id}" already exists.`);
    }

    const thread = this.threads.get(checkpoint.threadId);
    if (thread === undefined) {
      throw new NotFoundError(`Thread "${checkpoint.threadId}" does not exist.`);
    }

    const storedCheckpoint = clone(checkpoint);
    const threadTimestamp = timestampValue(thread.updatedAt, 'Thread.updatedAt');
    const updatedAt = new Date(Math.max(threadTimestamp, checkpointTimestamp)).toISOString();
    const updatedThread = clone({
      ...thread,
      status: checkpointTimestamp < threadTimestamp
        ? thread.status
        : nextThreadStatus(thread.status, checkpoint.type),
      updatedAt,
    });

    this.checkpoints.set(storedCheckpoint.id, storedCheckpoint);
    this.threads.set(updatedThread.id, updatedThread);
    return clone(storedCheckpoint);
  }

  async getCheckpointById(id: string): Promise<Checkpoint | null> {
    this.assertInitialized();
    const checkpoint = this.checkpoints.get(id);
    return checkpoint === undefined ? null : clone(checkpoint);
  }

  async listCheckpoints(filter: CheckpointFilter = {}): Promise<Checkpoint[]> {
    this.assertInitialized();
    const { limit, offset } = validatePagination(filter);
    const since = filter.since === undefined
      ? undefined
      : timestampValue(filter.since, 'CheckpointFilter.since');
    const until = filter.until === undefined
      ? undefined
      : timestampValue(filter.until, 'CheckpointFilter.until');

    if (since !== undefined && until !== undefined && since > until) {
      return [];
    }

    const matchingCheckpoints = [...this.checkpoints.values()]
      .filter((checkpoint) => matchesCheckpointFilter(checkpoint, filter))
      .sort((left, right) => {
        const leftTime = timestampValue(left.createdAt, 'Checkpoint.createdAt');
        const rightTime = timestampValue(right.createdAt, 'Checkpoint.createdAt');
        const timeOrder = filter.order === 'asc' ? leftTime - rightTime : rightTime - leftTime;
        return timeOrder || left.id.localeCompare(right.id);
      });

    return matchingCheckpoints.slice(offset, offset + limit).map((checkpoint) => clone(checkpoint));
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new ConnectionError('Storage adapter is not initialized.');
    }
  }
}
