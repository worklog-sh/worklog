export type ThreadStatus = 'active' | 'blocked' | 'paused' | 'finished' | 'archived';

export type CheckpointSource = 'git' | 'agent' | 'manual';

export type CheckpointType =
  | 'start'
  | 'progress'
  | 'blocked'
  | 'decision'
  | 'handoff'
  | 'finished';

/** A mutable task/workstream associated with a normalized project name. */
export type Thread = {
  readonly id: string;
  project: string;
  title: string;
  status: ThreadStatus;
  branch?: string;
  readonly createdAt: string;
  updatedAt: string;
};

/** Immutable event appended to a thread; corrections are additional checkpoints. */
export type Checkpoint = {
  readonly id: string;
  readonly threadId: string;
  readonly source: CheckpointSource;
  readonly type: CheckpointType;
  readonly summary: string;
  readonly nextStep?: string;
  readonly createdAt: string;
};

/** Exact-match thread filters. */
export type ThreadFilter = {
  status?: ThreadStatus | readonly ThreadStatus[];
  project?: string;
  branch?: string;
};

/** Exact-match checkpoint filters; date bounds are inclusive. */
export type CheckpointFilter = {
  threadId?: string;
  source?: CheckpointSource | readonly CheckpointSource[];
  type?: CheckpointType | readonly CheckpointType[];
  since?: string;
  until?: string;
  /** Maximum rows, default 100 and capped by the adapter. */
  limit?: number;
  /** Number of matching rows to skip. */
  offset?: number;
  /** Sort by createdAt; defaults to newest first, with ID tie-breaking. */
  order?: 'asc' | 'desc';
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
