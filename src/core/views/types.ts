import type {
  CheckpointSource,
  CheckpointType,
  StorageAdapter,
  ThreadStatus,
} from '../../storage/contracts.js';

/** Read-only storage surface used by every view. */
export type ViewStorage = Pick<
  StorageAdapter,
  'findProject' | 'listProjects' | 'listThreads' | 'getThreadById' | 'listCheckpoints'
>;

/** Thread as shown to humans and agents; optional fields are null, never omitted. */
export type ThreadView = {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  status: ThreadStatus;
  active: boolean;
  branch: string | null;
  summary: string | null;
  nextStep: string | null;
  updatedAt: string;
  archived: boolean;
  stale: boolean;
};

export type CheckpointView = {
  id: string;
  type: CheckpointType;
  source: CheckpointSource;
  summary: string;
  branch: string | null;
  createdAt: string;
};

export type ReadQuery = {
  statuses?: readonly ThreadStatus[];
  /** Any project name, path, or remote; normalized before lookup. */
  project?: string;
  limit?: number;
  includeArchived?: boolean;
};

export type ReadView = {
  kind: 'read';
  generatedAt: string;
  statuses: ThreadStatus[];
  projectId: string | null;
  limit: number;
  includeArchived: boolean;
  truncated: boolean;
  threads: ThreadView[];
};

export type StatusQuery = { project?: string };

export type StatusProject = { projectId: string; projectName: string; threads: ThreadView[] };

export type StatusView = {
  kind: 'status';
  generatedAt: string;
  staleAfterHours: number;
  projectId: string | null;
  totals: { blocked: number; inProgress: number; stale: number };
  projects: StatusProject[];
};

export type DailyWindowMode = 'last_active_day' | 'days';

export type DailyQuery = {
  /** Explicit rolling window in days (1..90). Omit to start from the last active day. */
  days?: number;
  /** Any project name, path, or remote; normalized before lookup. */
  project?: string;
};

export type DailyCompletedThread = ThreadView & {
  completedAt: string | null;
};

export type DailyView = {
  kind: 'daily';
  generatedAt: string;
  since: string;
  windowMode: DailyWindowMode;
  days: number | null;
  projectId: string | null;
  totals: { completed: number; inProgress: number; blocked: number };
  completed: DailyCompletedThread[];
  inProgress: ThreadView[];
  blocked: ThreadView[];
};

export type HandoffTarget =
  | { readonly threadId: string }
  | { readonly project: string }
  | { readonly inferredProject: string | null };

export type HandoffOptions = { limit?: number };

export type HandoffBudget = { maxChars: number; usedChars: number; estimatedTokens: number };

export type HandoffView = {
  kind: 'handoff';
  generatedAt: string;
  thread: ThreadView | null;
  checkpoints: CheckpointView[];
  omittedCheckpoints: number;
  budget: HandoffBudget;
  markdown: string;
};

export type RecapQuery = {
  days?: number;
  /** Any project name, path, or remote; normalized before lookup. */
  project?: string;
};

export type RecapThreadItem = ThreadView & {
  checkpointCount: number;
  highlights: string[];
  completedAt: string | null;
};

export type RecapProjectGroup = {
  projectId: string;
  projectName: string;
  completed: RecapThreadItem[];
  active: RecapThreadItem[];
};

export type RecapView = {
  kind: 'recap';
  generatedAt: string;
  since: string;
  days: number;
  projectId: string | null;
  totals: {
    projects: number;
    completed: number;
    blocked: number;
    inProgress: number;
    checkpoints: number;
  };
  projects: RecapProjectGroup[];
};
