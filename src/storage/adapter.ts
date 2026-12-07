import type {
  Checkpoint,
  CheckpointFilter,
  Thread,
  ThreadFilter,
} from './types.js';

/**
 * Persistence boundary for WorkLog.
 * Threads can be upserted and archived; checkpoints are append-only.
 */
export type StorageAdapter = {
  readonly kind: string;
  /** Opens storage and prepares its schema; safe to call repeatedly. */
  init(): Promise<void>;
  /** Releases resources; safe to call repeatedly. */
  close(): Promise<void>;
  /** Creates or updates a thread by ID while preserving its original createdAt. */
  upsertThread(thread: Thread): Promise<Thread>;
  /** Atomically creates a thread; throws ConflictError if the ID already exists. */
  createThread(thread: Thread): Promise<Thread>;
  getThreadById(id: string): Promise<Thread | null>;
  listThreads(filter?: ThreadFilter): Promise<Thread[]>;
  /** Archives finished threads last updated strictly before the ISO-8601 UTC cutoff. */
  archiveFinishedThreads(before: string): Promise<number>;
  /**
   * Appends a checkpoint and updates its parent thread atomically.
   * Checkpoints older than the thread's updatedAt do not change its status or updatedAt.
   * Callers must redact summary and nextStep before persistence.
   */
  appendCheckpoint(checkpoint: Checkpoint): Promise<Checkpoint>;
  getCheckpointById(id: string): Promise<Checkpoint | null>;
  listCheckpoints(filter?: CheckpointFilter): Promise<Checkpoint[]>;
};
