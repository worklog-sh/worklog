import type {
  Checkpoint,
  CheckpointFilter,
  NewThread,
  Project,
  ProjectAlias,
  ProjectRef,
  RecordCheckpointCommand,
  RecordCheckpointResult,
  SyncCursorState,
  SyncPullApplyInput,
  SyncPullApplyResult,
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
  /** Returns the project matching ref.key (alias first, then ID), creating it if missing. */
  ensureProject(ref: ProjectRef, createdAt: string): Promise<Project>;
  /** Looks up a normalized key by alias, then by ID; never creates. */
  findProject(key: string): Promise<Project | null>;
  listProjects(): Promise<Project[]>;
  /** Lists all project aliases sorted by alias. */
  listProjectAliases(): Promise<ProjectAlias[]>;
  /** Maps a normalized alias to a project; throws NotFoundError or ConflictError. */
  addProjectAlias(alias: string, projectId: string, createdAt: string): Promise<void>;
  /** Atomically creates an in_progress thread (and activates it when activate is true); throws ConflictError on duplicate ID. */
  createThread(thread: NewThread): Promise<Thread>;
  /** Changes title; never status. */
  updateThreadDetails(id: string, patch: { title?: string }): Promise<Thread>;
  /** Returns the project's currently active thread, or null if none is set or project does not exist. */
  getActiveThread(projectId: string): Promise<Thread | null>;
  /** Sets or clears a project's active thread; throws NotFoundError, ValidationError, or InvalidTransitionError. */
  setActiveThread(projectId: string, threadId: string | null): Promise<void>;
  getThreadById(id: string): Promise<Thread | null>;
  /** Most recently updated first, then by ID. */
  listThreads(filter?: ThreadFilter): Promise<Thread[]>;
  /** Archives completed threads whose completedAt is strictly before the cutoff. */
  archiveCompletedThreads(completedBefore: string, archivedAt: string): Promise<number>;
  /** Appends a checkpoint and updates (or creates) its thread atomically; see README#checkpoints. */
  recordCheckpoint(command: RecordCheckpointCommand): Promise<RecordCheckpointResult>;
  getCheckpointById(id: string): Promise<Checkpoint | null>;
  /** Newest first by default, then by ID. */
  listCheckpoints(filter?: CheckpointFilter): Promise<Checkpoint[]>;
  /** Returns the stored sync pull cursor for a normalized server URL. */
  getSyncCursor(serverUrl: string): Promise<SyncCursorState>;
  /** Lists checkpoints not yet recorded as synced with serverUrl, oldest first. */
  listUnsyncedCheckpoints(serverUrl: string, limit: number): Promise<Checkpoint[]>;
  /** Records checkpoint IDs as synced with serverUrl. */
  markCheckpointsSynced(serverUrl: string, checkpointIds: readonly string[], syncedAt: string): Promise<void>;
  /** Atomically merges pulled server entities without overriding local activeThreadId for open threads. */
  applySyncPull(serverUrl: string, payload: SyncPullApplyInput, syncedAt: string): Promise<SyncPullApplyResult>;
};
