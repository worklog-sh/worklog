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
