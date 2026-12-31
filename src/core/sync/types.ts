import { z } from 'zod';
import {
  MAX_BRANCH_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_NEXT_STEP_LENGTH,
  MAX_REMOTE_URL_LENGTH,
  MAX_SUMMARY_LENGTH,
  MAX_TITLE_LENGTH,
  timestampValue,
} from '../../storage/contracts.js';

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

const isCanonicalIso = (value: string): boolean => {
  try {
    timestampValue(value, 'timestamp');
    return true;
  } catch {
    return false;
  }
};

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const PROJECT_KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;

const IdSchema = z.string().regex(ID_PATTERN);
const ProjectKeySchema = z.string().regex(PROJECT_KEY_PATTERN);
const IsoTimestampSchema = z.string().refine(isCanonicalIso, { message: 'Invalid ISO-8601 UTC timestamp.' });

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

const PullThreadSchema = z.object({
  id: IdSchema,
  projectId: ProjectKeySchema,
  title: z.string().min(1).max(MAX_TITLE_LENGTH),
  titleUpdatedAt: IsoTimestampSchema,
  status: ThreadStatusSchema,
  latestBranch: z.string().max(MAX_BRANCH_LENGTH).optional(),
  latestCheckpointId: IdSchema.optional(),
  latestSummary: z.string().max(MAX_SUMMARY_LENGTH).optional(),
  latestNextStep: z.string().max(MAX_NEXT_STEP_LENGTH).optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  completedAt: IsoTimestampSchema.optional(),
  archivedAt: IsoTimestampSchema.optional(),
}).superRefine((thread, ctx) => {
  if ((thread.status === 'completed') !== (thread.completedAt !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Pulled thread status and completedAt disagree.' });
  }
  if (thread.archivedAt !== undefined && thread.status !== 'completed') {
    ctx.addIssue({ code: 'custom', message: 'Only completed threads can be archived.' });
  }
});

export const SyncPullResponseSchema = z.object({
  projects: z.array(z.object({
    id: ProjectKeySchema,
    displayName: z.string().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    remoteUrl: z.string().max(MAX_REMOTE_URL_LENGTH).optional(),
    createdAt: IsoTimestampSchema,
  })),
  projectAliases: z.array(z.object({
    alias: ProjectKeySchema,
    projectId: ProjectKeySchema,
    createdAt: IsoTimestampSchema,
  })),
  threads: z.array(PullThreadSchema),
  checkpoints: z.array(z.object({
    id: IdSchema,
    threadId: IdSchema,
    source: CheckpointSourceSchema,
    type: CheckpointTypeSchema,
    status: ThreadStatusSchema.optional(),
    summary: z.string().min(1).max(MAX_SUMMARY_LENGTH),
    nextStep: z.string().max(MAX_NEXT_STEP_LENGTH).optional(),
    branch: z.string().max(MAX_BRANCH_LENGTH).optional(),
    createdAt: IsoTimestampSchema,
  })),
  cursor: z.number().int().min(0),
  hasMore: z.boolean(),
});

export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;

export const SyncPairCodeResponseSchema = z.object({
  code: z.string().min(4).max(32).regex(/^[A-Za-z0-9-]+$/),
  expiresAt: IsoTimestampSchema,
  expiresIn: z.number().int().min(1),
});

export type SyncPairCodeResponse = z.infer<typeof SyncPairCodeResponseSchema>;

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
