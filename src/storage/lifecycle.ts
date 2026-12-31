import { InvalidTransitionError, ValidationError } from './errors.js';
import type { Checkpoint, NewThread, SyncPullThread, Thread, ThreadStatus } from './types.js';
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

/** Validates and converts a pulled remote thread into a local Thread row. */
export const threadFromPull = (thread: SyncPullThread): Thread => {
  if ((thread.status === 'completed') !== (thread.completedAt !== undefined)) {
    throw new ValidationError('Pulled thread status and completedAt disagree.');
  }
  if (thread.archivedAt !== undefined && thread.status !== 'completed') {
    throw new ValidationError('Only completed threads can be archived.');
  }
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    status: thread.status,
    ...(thread.latestBranch === undefined ? {} : { latestBranch: thread.latestBranch }),
    ...(thread.latestCheckpointId === undefined ? {} : { latestCheckpointId: thread.latestCheckpointId }),
    ...(thread.latestSummary === undefined ? {} : { latestSummary: thread.latestSummary }),
    ...(thread.latestNextStep === undefined ? {} : { latestNextStep: thread.latestNextStep }),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    ...(thread.completedAt === undefined ? {} : { completedAt: thread.completedAt }),
    ...(thread.archivedAt === undefined ? {} : { archivedAt: thread.archivedAt }),
  };
};

/** Property-order-independent Thread equality check. */
export const threadsEqual = (left: Thread, right: Thread): boolean => {
  return (
    left.id === right.id &&
    left.projectId === right.projectId &&
    left.title === right.title &&
    left.status === right.status &&
    left.latestBranch === right.latestBranch &&
    left.latestCheckpointId === right.latestCheckpointId &&
    left.latestSummary === right.latestSummary &&
    left.latestNextStep === right.latestNextStep &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.completedAt === right.completedAt &&
    left.archivedAt === right.archivedAt
  );
};

/** Reconciles a local thread with an optional pulled remote snapshot and all stored checkpoints. */
export const reconcileSyncedThread = (input: {
  readonly existing: Thread;
  readonly remote?: SyncPullThread;
  readonly storedCheckpoints: readonly Checkpoint[];
}): Thread => {
  const { existing, remote, storedCheckpoints } = input;
  const title = remote !== undefined && remote.titleUpdatedAt >= existing.updatedAt
    ? remote.title
    : existing.title;
  const mergedArchivedAt =
    remote?.archivedAt !== undefined && existing.archivedAt !== undefined
      ? (remote.archivedAt >= existing.archivedAt ? remote.archivedAt : existing.archivedAt)
      : (remote?.archivedAt ?? existing.archivedAt);

  // Preserve remote snapshot when its latest checkpoint has not arrived yet (paginated pull).
  const remoteLatestMissing =
    remote?.latestCheckpointId !== undefined &&
    !storedCheckpoints.some((cp) => cp.id === remote.latestCheckpointId);
  const existingLatestMissing =
    existing.latestCheckpointId !== undefined &&
    !storedCheckpoints.some((cp) => cp.id === existing.latestCheckpointId) &&
    !storedCheckpoints.some((cp) => cp.createdAt > existing.updatedAt);
  if (storedCheckpoints.length === 0 || remoteLatestMissing || (remote === undefined && existingLatestMissing)) {
    if (remote !== undefined && remote.updatedAt >= existing.updatedAt) {
      const snapshot = threadFromPull({
        ...remote,
        title,
        ...(mergedArchivedAt === undefined || remote.status !== 'completed' ? {} : { archivedAt: mergedArchivedAt }),
      });
      return snapshot;
    }
    const archivedAt = existing.status === 'completed' ? mergedArchivedAt : undefined;
    const { archivedAt: _ignored, ...rest } = existing;
    return {
      ...rest,
      title,
      ...(archivedAt === undefined ? {} : { archivedAt }),
    };
  }

  const initialBranch = existing.latestBranch ?? remote?.latestBranch;
  const folded = foldThreadCheckpoints(
    {
      id: existing.id,
      projectId: existing.projectId,
      title,
      createdAt: existing.createdAt,
      ...(initialBranch === undefined ? {} : { latestBranch: initialBranch }),
    },
    storedCheckpoints,
    {
      ...(remote?.latestCheckpointId === undefined ? {} : { remoteLatestCheckpointId: remote.latestCheckpointId }),
      ...(remote === undefined ? {} : { remoteStatus: remote.status }),
      ...(remote?.completedAt === undefined ? {} : { remoteCompletedAt: remote.completedAt }),
      ...(mergedArchivedAt === undefined ? {} : { archivedAt: mergedArchivedAt }),
    },
  );
  // Keep explicit status from existing thread when fold ended on the exact same checkpoint with no remote override.
  if (
    remote === undefined &&
    folded.latestCheckpointId !== undefined &&
    folded.latestCheckpointId === existing.latestCheckpointId &&
    folded.status !== existing.status
  ) {
    const { completedAt: _c, archivedAt: _a, latestNextStep: _n, ...rest } = folded;
    const archivedAt = existing.status === 'completed' ? existing.archivedAt : undefined;
    return {
      ...rest,
      status: existing.status,
      ...(existing.latestNextStep === undefined ? {} : { latestNextStep: existing.latestNextStep }),
      ...(existing.completedAt === undefined ? {} : { completedAt: existing.completedAt }),
      ...(archivedAt === undefined ? {} : { archivedAt }),
    };
  }
  return folded;
};
