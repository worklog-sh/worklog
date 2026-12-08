import type {
  Checkpoint,
  CheckpointFilter,
  Thread,
  ThreadFilter,
} from './types.js';

/** Persistence boundary for WorkLog; see src/storage/README.md. */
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
  /** Appends a checkpoint and updates its thread atomically; see src/storage/README.md#checkpoints. */
  appendCheckpoint(checkpoint: Checkpoint): Promise<Checkpoint>;
  getCheckpointById(id: string): Promise<Checkpoint | null>;
  listCheckpoints(filter?: CheckpointFilter): Promise<Checkpoint[]>;
};
