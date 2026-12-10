import type { StorageAdapter } from '../../../storage/adapter.js';
import { createStorageAdapter } from '../../../storage/factory.js';
import type { CheckpointSource, CheckpointType, Thread, ThreadStatus } from '../../../storage/types.js';

export const NOW = new Date('2026-12-08T12:00:00.000Z');

export const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();

export const createStorage = async (type: 'memory' | 'sqlite' = 'memory'): Promise<StorageAdapter> => {
  const storage = createStorageAdapter(type === 'memory' ? { type } : { type, dbPath: ':memory:' });
  await storage.init();
  return storage;
};

export type SeedCheckpoint = {
  thread: string;
  project?: string;
  projectName?: string;
  title?: string;
  branch?: string;
  status?: ThreadStatus;
  source?: CheckpointSource;
  type?: CheckpointType;
  summary?: string;
  nextStep?: string;
  at: string;
  id?: string;
};

let sequence = 0;

/** Appends a checkpoint to `thread`, creating the project and thread on first use. */
export const seed = async (storage: StorageAdapter, input: SeedCheckpoint): Promise<Thread> => {
  const projectId = input.project ?? 'worklog';
  if ((await storage.getThreadById(input.thread)) === null) {
    await storage.ensureProject({ key: projectId, displayName: input.projectName ?? projectId }, input.at);
    await storage.createThread({
      id: input.thread,
      projectId,
      title: input.title ?? `Title ${input.thread}`,
      createdAt: input.at,
    });
  }
  sequence += 1;
  const result = await storage.recordCheckpoint({
    checkpoint: {
      id: input.id ?? `cp-${input.thread}-${sequence}`,
      source: input.source ?? 'manual',
      type: input.type ?? 'progress',
      summary: input.summary ?? `Summary ${input.thread}`,
      ...(input.nextStep === undefined ? {} : { nextStep: input.nextStep }),
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      createdAt: input.at,
    },
    ...(input.status === undefined ? {} : { status: input.status }),
    target: { kind: 'thread', threadId: input.thread },
  });
  return result.thread;
};
