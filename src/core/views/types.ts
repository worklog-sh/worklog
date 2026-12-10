import type { StorageAdapter } from '../../storage/adapter.js';
import type { CheckpointSource, CheckpointType, ThreadStatus } from '../../storage/types.js';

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

export type DailyQuery = { project?: string };

export type DailyProject = { projectId: string; projectName: string; threads: ThreadView[] };

export type DailyView = {
  kind: 'daily';
  generatedAt: string;
  staleAfterHours: number;
  projectId: string | null;
  totals: { blocked: number; inProgress: number; stale: number };
  projects: DailyProject[];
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
