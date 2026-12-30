import { InvalidTransitionError } from './errors.js';
import type { Checkpoint, NewThread, Thread, ThreadStatus } from './types.js';
import { statusForType } from './validation.js';

/** Thread row for a newly created thread, before any checkpoint is applied. */
export const initialThread = (thread: NewThread): Thread => ({
  id: thread.id,
  projectId: thread.projectId,
  title: thread.title,
  status: 'in_progress',
  ...(thread.latestBranch === undefined ? {} : { latestBranch: thread.latestBranch }),
  createdAt: thread.createdAt,
  updatedAt: thread.createdAt,
});

export const assertNotArchived = (thread: Thread): void => {
  if (thread.archivedAt !== undefined) {
    throw new InvalidTransitionError('The thread is archived and can no longer change.');
  }
};

/**
 * Applies a checkpoint to its thread; see src/storage/README.md#checkpoints.
 * Late checkpoints (older than thread.updatedAt) leave the thread unchanged.
 */
export const applyCheckpoint = (
  thread: Thread,
  checkpoint: Checkpoint,
  explicitStatus?: ThreadStatus,
): { thread: Thread; reopened: boolean } => {
  assertNotArchived(thread);
  // Canonical ISO timestamps compare chronologically as strings.
  if (checkpoint.createdAt < thread.updatedAt) {
    return { thread, reopened: false };
  }

  const status = explicitStatus ?? statusForType(checkpoint.type) ?? thread.status;
  const completedAt = status !== 'completed'
    ? undefined
    : thread.status === 'completed' ? thread.completedAt : checkpoint.createdAt;
  // A checkpoint without a next step keeps the previous one, unless the thread just completed.
  const latestNextStep = checkpoint.nextStep
    ?? (status === 'completed' ? undefined : thread.latestNextStep);
  const latestBranch = checkpoint.branch ?? thread.latestBranch;

  const {
    completedAt: _completedAt,
    latestNextStep: _latestNextStep,
    latestBranch: _latestBranch,
    ...rest
  } = thread;
  return {
    thread: {
      ...rest,
      status,
      updatedAt: checkpoint.createdAt,
      latestCheckpointId: checkpoint.id,
      latestSummary: checkpoint.summary,
      ...(latestBranch === undefined ? {} : { latestBranch }),
      ...(latestNextStep === undefined ? {} : { latestNextStep }),
      ...(completedAt === undefined ? {} : { completedAt }),
    },
    reopened: thread.status === 'completed' && status !== 'completed',
  };
};

export const isOpenThread = (thread: Thread): boolean => {
  return thread.archivedAt === undefined && thread.status !== 'completed';
};

const compareLex = (left: string, right: string): number => {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
};

/** Folds all stored checkpoints for a thread chronologically, clearing sticky nextStep on completion. */
export const foldThreadCheckpoints = (
  base: {
    readonly id: string;
    readonly projectId: string;
    readonly title: string;
    readonly createdAt: string;
    readonly latestBranch?: string;
  },
  checkpoints: readonly Checkpoint[],
  options: {
    readonly remoteLatestCheckpointId?: string;
    readonly remoteStatus?: ThreadStatus;
    readonly remoteCompletedAt?: string;
    readonly archivedAt?: string;
  } = {},
): Thread => {
  const ordered = [...checkpoints].sort(
    (left, right) => compareLex(left.createdAt, right.createdAt) || compareLex(left.id, right.id),
  );

  let status: ThreadStatus = 'in_progress';
  let latestBranch = base.latestBranch;
  let latestCheckpointId: string | undefined;
  let latestSummary: string | undefined;
  let latestNextStep: string | undefined;
  let updatedAt = base.createdAt;
  let completedAt: string | undefined;

  for (const checkpoint of ordered) {
    if (checkpoint.createdAt < updatedAt) {
      continue;
    }
    const implied = statusForType(checkpoint.type);
    const nextStatus: ThreadStatus =
      checkpoint.id === options.remoteLatestCheckpointId && options.remoteStatus !== undefined
        ? options.remoteStatus
        : (implied ?? status);
    completedAt = nextStatus !== 'completed'
      ? undefined
      : status === 'completed'
        ? completedAt
        : (checkpoint.id === options.remoteLatestCheckpointId && options.remoteCompletedAt !== undefined
            ? options.remoteCompletedAt
            : checkpoint.createdAt);
    latestNextStep = nextStatus === 'completed' ? undefined : (checkpoint.nextStep ?? latestNextStep);
    latestBranch = checkpoint.branch ?? latestBranch;
    latestCheckpointId = checkpoint.id;
    latestSummary = checkpoint.summary;
    status = nextStatus;
    updatedAt = checkpoint.createdAt;
  }

  const archivedAt = status === 'completed' ? options.archivedAt : undefined;
  return {
    id: base.id,
    projectId: base.projectId,
    title: base.title,
    status,
    ...(latestBranch === undefined ? {} : { latestBranch }),
    ...(latestCheckpointId === undefined ? {} : { latestCheckpointId }),
    ...(latestSummary === undefined ? {} : { latestSummary }),
    ...(latestNextStep === undefined ? {} : { latestNextStep }),
    createdAt: base.createdAt,
    updatedAt,
    ...(completedAt === undefined ? {} : { completedAt }),
    ...(archivedAt === undefined ? {} : { archivedAt }),
  };
};
