export type ThreadStatus = 'in_progress' | 'blocked' | 'completed';

/** git = Git hooks, agent = MCP tools and SKILL.md agents, manual = CLI. */
export type CheckpointSource = 'git' | 'agent' | 'manual';

export type CheckpointType =
  | 'start'
  | 'progress'
  | 'blocked'
  | 'decision'
  | 'handoff'
  | 'completed';

/** A normalized project; `id` is the canonical key from normalizeProjectKey. */
export type Project = {
  readonly id: string;
  displayName: string;
  remoteUrl?: string;
  activeThreadId: string | null;
  readonly createdAt: string;
};

/** Identifies a project by an already-normalized key. */
export type ProjectRef = {
  readonly key: string;
  readonly displayName: string;
  readonly remoteUrl?: string;
};

/** A mutable task/workstream; its status only changes through checkpoints and archiving. */
export type Thread = {
  readonly id: string;
  projectId: string;
  title: string;
  status: ThreadStatus;
  latestBranch?: string;
  latestCheckpointId?: string;
  latestSummary?: string;
  latestNextStep?: string;
  readonly createdAt: string;
  updatedAt: string;
  completedAt?: string;
  archivedAt?: string;
};

/** Input for createThread; new threads start in_progress with updatedAt = createdAt. */
export type NewThread = {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly latestBranch?: string;
  readonly activate?: boolean;
  readonly createdAt: string;
};

/** Immutable event appended to a thread; corrections are additional checkpoints. */
export type Checkpoint = {
  readonly id: string;
  readonly threadId: string;
  readonly source: CheckpointSource;
  readonly type: CheckpointType;
  readonly summary: string;
  readonly nextStep?: string;
  readonly branch?: string;
  readonly createdAt: string;
};

export type RecordCheckpointTarget =
  | { readonly kind: 'thread'; readonly threadId: string }
  | {
      readonly kind: 'resolve';
      readonly project: ProjectRef;
      /** Used only when no active thread exists for the project. */
      readonly newThread: { readonly id: string; readonly title: string };
    };

/** Everything needed to append a checkpoint and update its thread in one transaction. */
export type RecordCheckpointCommand = {
  readonly checkpoint: Omit<Checkpoint, 'threadId'>;
  /** Explicit target status; otherwise derived from checkpoint.type. */
  readonly status?: ThreadStatus;
  readonly target: RecordCheckpointTarget;
};

export type RecordCheckpointResult = {
  thread: Thread;
  checkpoint: Checkpoint;
  threadCreated: boolean;
  reopened: boolean;
  activeThreadCleared: boolean;
};

export type OneOrMany<T> = T | readonly T[];

export type Page = {
  /** Maximum rows, default 100 and capped at 1000. */
  limit?: number;
  /** Number of matching rows to skip. */
  offset?: number;
  /** Defaults to newest first, with ID tie-breaking. */
  order?: 'asc' | 'desc';
};

/** Thread filters; archived threads are hidden unless includeArchived is true. */
export type ThreadFilter = Page & {
  ids?: readonly string[];
  status?: OneOrMany<ThreadStatus>;
  projectId?: OneOrMany<string>;
  /** Inclusive lower bound on updatedAt. */
  updatedSince?: string;
  /** Exclusive upper bound on updatedAt. */
  updatedBefore?: string;
  includeArchived?: boolean;
};

/** Checkpoint filters; date bounds are inclusive. */
export type CheckpointFilter = Page & {
  threadId?: OneOrMany<string>;
  projectId?: OneOrMany<string>;
  source?: OneOrMany<CheckpointSource>;
  type?: OneOrMany<CheckpointType>;
  since?: string;
  until?: string;
};

export type SqliteStorageConfig = {
  type: 'sqlite';
  /** Absolute path, a "~"-prefixed path, or ":memory:". Defaults to ~/.worklog/log.db. */
  dbPath?: string;
  /** Maximum wait in milliseconds for a contended write lock (0–60000). Defaults to 5000. */
  busyTimeoutMs?: number;
};

export type MemoryStorageConfig = {
  type: 'memory';
};

export type StorageConfig = SqliteStorageConfig | MemoryStorageConfig;

export type ProjectAlias = {
  readonly alias: string;
  readonly projectId: string;
  readonly createdAt: string;
};

export type SyncCursorState = {
  readonly lastPullCursor: number;
  readonly lastSyncedAt?: string;
};

export type SyncPullProject = {
  readonly id: string;
  readonly displayName: string;
  readonly remoteUrl?: string;
  readonly createdAt: string;
};

export type SyncPullThread = {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly titleUpdatedAt: string;
  readonly status: ThreadStatus;
  readonly latestBranch?: string;
  readonly latestCheckpointId?: string;
  readonly latestSummary?: string;
  readonly latestNextStep?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
  readonly archivedAt?: string;
};

export type SyncPullApplyInput = {
  readonly projects: readonly SyncPullProject[];
  readonly projectAliases: readonly ProjectAlias[];
  readonly threads: readonly SyncPullThread[];
  readonly checkpoints: readonly Checkpoint[];
  readonly cursor: number;
};

export type SyncPullApplyResult = {
  readonly projectsUpserted: number;
  readonly aliasesUpserted: number;
  readonly threadsUpserted: number;
  readonly checkpointsInserted: number;
  readonly cursor: number;
};
