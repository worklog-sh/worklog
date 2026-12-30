import { z } from 'zod';

export type SyncMode = 'both' | 'push' | 'pull';

export type SyncErrorCode =
  | 'SYNC_AUTH'
  | 'SYNC_QUOTA'
  | 'SYNC_PAYLOAD_TOO_LARGE'
  | 'SYNC_HTTP'
  | 'SYNC_NETWORK'
  | 'SYNC_PROTOCOL';

/** Safe sync error whose messages never include tokens, credentials, or raw server bodies. */
export class SyncError extends Error {
  readonly code: SyncErrorCode;

  constructor(message: string, code: SyncErrorCode, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SyncError';
    this.code = code;
  }
}

export const SyncPushResponseSchema = z.object({
  cursor: z.number().int().min(0),
  accepted: z.object({
    projects: z.number().int().min(0),
    projectAliases: z.number().int().min(0),
    threads: z.number().int().min(0),
    checkpoints: z.number().int().min(0),
  }),
  duplicates: z.object({
    checkpoints: z.number().int().min(0),
  }),
});

export type SyncPushResponse = z.infer<typeof SyncPushResponseSchema>;

const ThreadStatusSchema = z.enum(['in_progress', 'blocked', 'completed']);
const CheckpointSourceSchema = z.enum(['git', 'agent', 'manual']);
const CheckpointTypeSchema = z.enum(['start', 'progress', 'blocked', 'decision', 'handoff', 'completed']);

export const SyncPullResponseSchema = z.object({
  projects: z.array(z.object({
    id: z.string().min(1),
    displayName: z.string().min(1),
    remoteUrl: z.string().optional(),
    createdAt: z.string().min(1),
  })),
  projectAliases: z.array(z.object({
    alias: z.string().min(1),
    projectId: z.string().min(1),
    createdAt: z.string().min(1),
  })),
  threads: z.array(z.object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    title: z.string().min(1),
    titleUpdatedAt: z.string().min(1),
    status: ThreadStatusSchema,
    latestBranch: z.string().optional(),
    latestCheckpointId: z.string().optional(),
    latestSummary: z.string().optional(),
    latestNextStep: z.string().optional(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    completedAt: z.string().optional(),
    archivedAt: z.string().optional(),
  })),
  checkpoints: z.array(z.object({
    id: z.string().min(1),
    threadId: z.string().min(1),
    source: CheckpointSourceSchema,
    type: CheckpointTypeSchema,
    status: ThreadStatusSchema.optional(),
    summary: z.string().min(1),
    nextStep: z.string().optional(),
    branch: z.string().optional(),
    createdAt: z.string().min(1),
  })),
  cursor: z.number().int().min(0),
  hasMore: z.boolean(),
});

export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;

export type SyncPushPayload = {
  readonly projects?: readonly {
    readonly id: string;
    readonly displayName: string;
    readonly remoteUrl?: string;
    readonly createdAt: string;
  }[];
  readonly projectAliases?: readonly {
    readonly alias: string;
    readonly projectId: string;
    readonly createdAt: string;
  }[];
  readonly threads?: readonly {
    readonly id: string;
    readonly projectId: string;
    readonly title: string;
    readonly titleUpdatedAt?: string;
    readonly latestBranch?: string;
    readonly createdAt: string;
    readonly archivedAt?: string;
  }[];
  readonly checkpoints?: readonly {
    readonly id: string;
    readonly threadId: string;
    readonly source: 'git' | 'agent' | 'manual';
    readonly type: 'start' | 'progress' | 'blocked' | 'decision' | 'handoff' | 'completed';
    readonly summary: string;
    readonly nextStep?: string;
    readonly branch?: string;
    readonly createdAt: string;
  }[];
};

export type SyncFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type SyncResult = {
  readonly mode: SyncMode;
  readonly pushed: {
    readonly projects: number;
    readonly projectAliases: number;
    readonly threads: number;
    readonly checkpoints: number;
    readonly duplicateCheckpoints: number;
  };
  readonly pulled: {
    readonly pages: number;
    readonly projects: number;
    readonly projectAliases: number;
    readonly threads: number;
    readonly checkpoints: number;
  };
  readonly cursor: number;
};
