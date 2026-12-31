import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StorageAdapter } from '../adapter.js';
import {
  ConflictError,
  InvalidTransitionError,
  NotFoundError,
  ValidationError,
} from '../errors.js';
import type {
  Checkpoint,
  CheckpointType,
  RecordCheckpointCommand,
  Thread,
  ThreadStatus,
} from '../types.js';

export type ContractTestFactory = {
  create: () => Promise<StorageAdapter> | StorageAdapter;
  cleanup?: () => Promise<void> | void;
};

const T0 = '2025-01-01T00:00:00.000Z';

let sequence = 0;

const nextId = (prefix: string): string => {
  sequence += 1;
  return `${prefix}-${sequence}`;
};

/** Minute offsets from T0, so test timelines read as small integers. */
const at = (minutes: number): string => new Date(Date.parse(T0) + minutes * 60_000).toISOString();

const sortedIds = <T extends { id: string }>(items: readonly T[]): string[] => {
  return items.map(({ id }) => id).sort();
};

type CheckpointInput = {
  id?: string;
  type?: CheckpointType;
  source?: Checkpoint['source'];
  summary?: string;
  nextStep?: string;
  branch?: string;
  createdAt?: string;
  status?: ThreadStatus;
};

const checkpointFields = (input: CheckpointInput): RecordCheckpointCommand['checkpoint'] => {
  const id = input.id ?? nextId('checkpoint');
  return {
    id,
    source: input.source ?? 'manual',
    type: input.type ?? 'progress',
    summary: input.summary ?? `Checkpoint ${id}`,
    ...(input.nextStep === undefined ? {} : { nextStep: input.nextStep }),
    ...(input.branch === undefined ? {} : { branch: input.branch }),
    createdAt: input.createdAt ?? at(1),
  };
};

export const runStorageAdapterContractTests = (
  adapterName: string,
  factory: ContractTestFactory,
): void => {
  describe(`${adapterName} storage adapter contract`, () => {
    let adapter: StorageAdapter;

    const seedProject = async (key = 'worklog'): Promise<void> => {
      await adapter.ensureProject({ key, displayName: key }, T0);
    };

    const seedThread = async (
      overrides: { id?: string; projectId?: string; activate?: boolean; createdAt?: string } = {},
    ): Promise<Thread> => {
      const projectId = overrides.projectId ?? 'worklog';
      await seedProject(projectId);
      return adapter.createThread({
        id: overrides.id ?? nextId('thread'),
        projectId,
        title: 'Seeded thread',
        ...(overrides.activate === undefined ? {} : { activate: overrides.activate }),
        createdAt: overrides.createdAt ?? T0,
      });
    };

    const recordOn = (threadId: string, input: CheckpointInput = {}) => {
      return adapter.recordCheckpoint({
        checkpoint: checkpointFields(input),
        ...(input.status === undefined ? {} : { status: input.status }),
        target: { kind: 'thread', threadId },
      });
    };

    const resolveOn = (
      project: string,
      input: CheckpointInput & { newThreadId?: string } = {},
    ) => {
      return adapter.recordCheckpoint({
        checkpoint: checkpointFields(input),
        ...(input.status === undefined ? {} : { status: input.status }),
        target: {
          kind: 'resolve',
          project: { key: project, displayName: project },
          newThread: { id: input.newThreadId ?? nextId('thread'), title: 'Resolved thread' },
        },
      });
    };

    beforeEach(async () => {
      adapter = await factory.create();
      await adapter.init();
    });

    afterEach(async () => {
      await adapter.close();
      await factory.cleanup?.();
    });

    describe('lifecycle', () => {
      it('initializes idempotently without wiping data and closes idempotently', async () => {
        const thread = await seedThread();

        await adapter.init();
        await expect(adapter.getThreadById(thread.id)).resolves.toEqual(thread);

        await adapter.close();
        await adapter.close();
      });
    });

    describe('projects', () => {
      it('creates a project once and returns the existing one afterwards', async () => {
        const first = await adapter.ensureProject(
          { key: 'worklog', displayName: 'WorkLog', remoteUrl: 'https://example.test/worklog.git' },
          T0,
        );
        const second = await adapter.ensureProject({ key: 'worklog', displayName: 'Other' }, at(5));

        expect(first).toEqual({
          id: 'worklog',
          displayName: 'WorkLog',
          remoteUrl: 'https://example.test/worklog.git',
          activeThreadId: null,
          createdAt: T0,
        });
        expect(second).toEqual(first);
        await expect(adapter.listProjects()).resolves.toEqual([first]);
      });

      it('rejects keys that are not normalized', async () => {
        await expect(
          adapter.ensureProject({ key: 'WorkLog CLI', displayName: 'WorkLog' }, T0),
        ).rejects.toBeInstanceOf(ValidationError);
      });

      it('resolves aliases to their project and rejects conflicting aliases', async () => {
        await seedProject('worklog');
        await seedProject('other');
        await adapter.addProjectAlias('worklog-cli', 'worklog', T0);
        await adapter.addProjectAlias('worklog-cli', 'worklog', T0);

        await expect(adapter.findProject('worklog-cli')).resolves.toMatchObject({ id: 'worklog' });
        await expect(
          adapter.ensureProject({ key: 'worklog-cli', displayName: 'x' }, T0),
        ).resolves.toMatchObject({ id: 'worklog' });
        await expect(adapter.addProjectAlias('worklog-cli', 'other', T0))
          .rejects.toBeInstanceOf(ConflictError);
        await expect(adapter.addProjectAlias('other', 'worklog', T0))
          .rejects.toBeInstanceOf(ConflictError);
        await expect(adapter.addProjectAlias('x', 'missing', T0))
          .rejects.toBeInstanceOf(NotFoundError);
        await expect(adapter.findProject('missing')).resolves.toBeNull();
      });
    });

    describe('threads', () => {
      it('creates an in_progress thread and rejects duplicates', async () => {
        const thread = await seedThread({ id: 'thread-a', activate: true });

        expect(thread).toEqual({
          id: 'thread-a',
          projectId: 'worklog',
          title: 'Seeded thread',
          status: 'in_progress',
          createdAt: T0,
          updatedAt: T0,
        });
        await expect(adapter.getThreadById('thread-a')).resolves.toEqual(thread);
        await expect(adapter.getActiveThread('worklog')).resolves.toEqual(thread);
        await expect(seedThread({ id: 'thread-a' })).rejects.toBeInstanceOf(ConflictError);
      });

      it('manages the per-project active thread pointer with validation', async () => {
        const t1 = await seedThread({ id: 't1' });
        const t2 = await seedThread({ id: 't2' });
        const other = await seedThread({ id: 'other-t', projectId: 'other' });

        await expect(adapter.getActiveThread('worklog')).resolves.toBeNull();
        await adapter.setActiveThread('worklog', t1.id);
        await expect(adapter.getActiveThread('worklog')).resolves.toEqual(t1);

        await adapter.setActiveThread('worklog', t2.id);
        await expect(adapter.getActiveThread('worklog')).resolves.toEqual(t2);

        await adapter.setActiveThread('worklog', null);
        await expect(adapter.getActiveThread('worklog')).resolves.toBeNull();

        await expect(adapter.setActiveThread('missing', t1.id)).rejects.toBeInstanceOf(NotFoundError);
        await expect(adapter.setActiveThread('worklog', 'missing')).rejects.toBeInstanceOf(NotFoundError);
        await expect(adapter.setActiveThread('worklog', other.id)).rejects.toBeInstanceOf(ValidationError);

        await recordOn(t1.id, { type: 'completed', createdAt: at(1) });
        await expect(adapter.setActiveThread('worklog', t1.id)).rejects.toBeInstanceOf(InvalidTransitionError);
      });

      it('rejects a thread for a missing project', async () => {
        await expect(
          adapter.createThread({ id: 't', projectId: 'missing', title: 'x', createdAt: T0 }),
        ).rejects.toBeInstanceOf(NotFoundError);
      });

      it('returns null for a missing thread', async () => {
        await expect(adapter.getThreadById('missing')).resolves.toBeNull();
      });

      it('updates title without touching status', async () => {
        const thread = await seedThread();

        await expect(adapter.updateThreadDetails(thread.id, { title: 'Renamed' }))
          .resolves.toEqual({ ...thread, title: 'Renamed' });
        const stored = await adapter.getThreadById(thread.id);
        expect(stored).toEqual({
          id: thread.id,
          projectId: 'worklog',
          title: 'Renamed',
          status: 'in_progress',
          createdAt: T0,
          updatedAt: T0,
        });
        await expect(adapter.updateThreadDetails('missing', { title: 'x' }))
          .rejects.toBeInstanceOf(NotFoundError);
      });

      it('filters by ids, status, project, and updatedAt bounds', async () => {
        await seedThread({ id: 'a' });
        await seedThread({ id: 'b' });
        await seedThread({ id: 'c', projectId: 'other' });
        await recordOn('b', { type: 'blocked', createdAt: at(2) });
        await recordOn('c', { type: 'completed', createdAt: at(3) });

        expect(sortedIds(await adapter.listThreads({ status: 'in_progress' }))).toEqual(['a']);
        expect(sortedIds(await adapter.listThreads({ status: ['blocked', 'completed'] })))
          .toEqual(['b', 'c']);
        expect(sortedIds(await adapter.listThreads({ projectId: 'worklog' }))).toEqual(['a', 'b']);
        expect(sortedIds(await adapter.listThreads({ ids: ['a', 'c', 'zzz'] }))).toEqual(['a', 'c']);
        expect(sortedIds(await adapter.listThreads({ ids: [] }))).toEqual([]);
        expect(sortedIds(await adapter.listThreads({ updatedSince: at(2) }))).toEqual(['b', 'c']);
        expect(sortedIds(await adapter.listThreads({ updatedBefore: at(3) }))).toEqual(['a', 'b']);
      });

      it('lists by most recent update, then ID, and paginates', async () => {
        await seedThread({ id: 'order-b' });
        await seedThread({ id: 'order-c' });
        await seedThread({ id: 'order-a' });
        await recordOn('order-b', { createdAt: at(2) });
        await recordOn('order-a', { createdAt: at(2) });

        expect((await adapter.listThreads()).map(({ id }) => id))
          .toEqual(['order-a', 'order-b', 'order-c']);
        expect((await adapter.listThreads({ order: 'asc' })).map(({ id }) => id))
          .toEqual(['order-c', 'order-a', 'order-b']);
        expect((await adapter.listThreads({ limit: 1, offset: 1 })).map(({ id }) => id))
          .toEqual(['order-b']);
      });

      it('archives completed threads before the cutoff and hides them by default', async () => {
        await seedThread({ id: 'old' });
        await seedThread({ id: 'at-cutoff' });
        await seedThread({ id: 'open' });
        await recordOn('old', { type: 'completed', createdAt: at(1) });
        await recordOn('at-cutoff', { type: 'completed', createdAt: at(2) });

        await expect(adapter.archiveCompletedThreads(at(2), at(10))).resolves.toBe(1);
        await expect(adapter.getThreadById('old')).resolves.toMatchObject({
          status: 'completed',
          archivedAt: at(10),
        });
        expect(sortedIds(await adapter.listThreads())).toEqual(['at-cutoff', 'open']);
        expect(sortedIds(await adapter.listThreads({ includeArchived: true })))
          .toEqual(['at-cutoff', 'old', 'open']);
        await expect(adapter.archiveCompletedThreads(at(2), at(11))).resolves.toBe(0);
        await expect(adapter.updateThreadDetails('old', { title: 'x' }))
          .rejects.toBeInstanceOf(InvalidTransitionError);
      });
    });

    describe('recordCheckpoint', () => {
      it('appends to a thread and denormalizes the latest fields', async () => {
        const thread = await seedThread();
        const result = await recordOn(thread.id, {
          id: 'cp-1',
          source: 'agent',
          type: 'handoff',
          summary: 'Wired the adapter',
          nextStep: 'Write tests',
          createdAt: at(1),
        });

        expect(result).toEqual({
          thread: {
            ...thread,
            updatedAt: at(1),
            latestCheckpointId: 'cp-1',
            latestSummary: 'Wired the adapter',
            latestNextStep: 'Write tests',
          },
          checkpoint: {
            id: 'cp-1',
            threadId: thread.id,
            source: 'agent',
            type: 'handoff',
            summary: 'Wired the adapter',
            nextStep: 'Write tests',
            createdAt: at(1),
          },
          threadCreated: false,
          reopened: false,
          activeThreadCleared: false,
        });
        await expect(adapter.getThreadById(thread.id)).resolves.toEqual(result.thread);
        await expect(adapter.getCheckpointById('cp-1')).resolves.toEqual(result.checkpoint);
      });

      it('carries the next step forward and clears it on completion', async () => {
        const thread = await seedThread();
        await recordOn(thread.id, { nextStep: 'Step one', createdAt: at(1) });
        await expect(recordOn(thread.id, { createdAt: at(2) }))
          .resolves.toMatchObject({ thread: { latestNextStep: 'Step one' } });
        const done = await recordOn(thread.id, { type: 'completed', createdAt: at(3) });
        expect(done.thread.latestNextStep).toBeUndefined();
        expect(done.thread.completedAt).toBe(at(3));
      });

      it('transitions in_progress -> blocked -> in_progress -> completed -> reopened', async () => {
        const thread = await seedThread();

        await expect(recordOn(thread.id, { type: 'blocked', createdAt: at(1) }))
          .resolves.toMatchObject({ thread: { status: 'blocked' } });
        await expect(recordOn(thread.id, { type: 'decision', createdAt: at(2) }))
          .resolves.toMatchObject({ thread: { status: 'blocked', updatedAt: at(2) } });
        await expect(recordOn(thread.id, { type: 'progress', createdAt: at(3) }))
          .resolves.toMatchObject({ thread: { status: 'in_progress' } });
        await expect(recordOn(thread.id, { type: 'completed', createdAt: at(4) }))
          .resolves.toMatchObject({ thread: { status: 'completed', completedAt: at(4) } });
        await expect(recordOn(thread.id, { type: 'handoff', createdAt: at(5) }))
          .resolves.toMatchObject({ thread: { status: 'completed', completedAt: at(4) } });

        const reopened = await recordOn(thread.id, { type: 'start', createdAt: at(6) });
        expect(reopened.reopened).toBe(true);
        expect(reopened.thread.status).toBe('in_progress');
        expect(reopened.thread.completedAt).toBeUndefined();
      });

      it('applies an explicit status to decision and handoff checkpoints', async () => {
        const thread = await seedThread();
        await expect(recordOn(thread.id, { type: 'decision', status: 'blocked' }))
          .resolves.toMatchObject({ thread: { status: 'blocked' } });
        await expect(recordOn(thread.id, { type: 'progress', status: 'blocked', createdAt: at(2) }))
          .rejects.toBeInstanceOf(ValidationError);
      });

      it('keeps the thread unchanged for a late checkpoint but stores it', async () => {
        const thread = await seedThread();
        const done = await recordOn(thread.id, { type: 'completed', createdAt: at(3) });
        const late = await recordOn(thread.id, { id: 'late', type: 'blocked', createdAt: at(2) });

        expect(late.thread).toEqual(done.thread);
        await expect(adapter.getThreadById(thread.id)).resolves.toEqual(done.thread);
        await expect(adapter.getCheckpointById('late')).resolves.toMatchObject({ type: 'blocked' });
      });

      it('rejects checkpoints on archived threads', async () => {
        const thread = await seedThread();
        await recordOn(thread.id, { type: 'completed', createdAt: at(1) });
        await adapter.archiveCompletedThreads(at(2), at(2));

        await expect(recordOn(thread.id, { createdAt: at(3) }))
          .rejects.toBeInstanceOf(InvalidTransitionError);
      });

      it('rejects a missing thread and a duplicate checkpoint ID', async () => {
        await expect(recordOn('missing-thread')).rejects.toBeInstanceOf(NotFoundError);
        const thread = await seedThread();
        await recordOn(thread.id, { id: 'dup' });
        await expect(recordOn(thread.id, { id: 'dup', createdAt: at(2) }))
          .rejects.toBeInstanceOf(ConflictError);
      });

      it('rejects empty summaries and invalid timestamps', async () => {
        const thread = await seedThread();
        await expect(recordOn(thread.id, { summary: '   ' })).rejects.toBeInstanceOf(ValidationError);
        await expect(recordOn(thread.id, { createdAt: '2025-01-01' }))
          .rejects.toBeInstanceOf(ValidationError);
      });
    });

    describe('thread resolution', () => {
      it('creates the project and active thread when nothing is active', async () => {
        const result = await resolveOn('fresh', { newThreadId: 'new-thread', branch: 'main' });

        expect(result.threadCreated).toBe(true);
        expect(result.thread).toMatchObject({
          id: 'new-thread',
          projectId: 'fresh',
          latestBranch: 'main',
          title: 'Resolved thread',
          status: 'in_progress',
          createdAt: at(1),
        });
        expect(result.checkpoint.branch).toBe('main');
        await expect(adapter.findProject('fresh')).resolves.toMatchObject({
          id: 'fresh',
          activeThreadId: 'new-thread',
        });
      });

      it('reuses the active thread across branch hops without splitting, and clears active pointer on completion', async () => {
        await resolveOn('worklog', { newThreadId: 'task-1', branch: 'feat/auth', createdAt: at(1) });
        const hopped = await resolveOn('worklog', { branch: 'pre-prod', createdAt: at(2) });
        const dev = await resolveOn('worklog', { branch: 'dev', createdAt: at(3) });

        expect(hopped.thread.id).toBe('task-1');
        expect(dev.thread).toMatchObject({ id: 'task-1', latestBranch: 'dev' });
        expect((await adapter.listCheckpoints({ threadId: 'task-1', order: 'asc' })).map((c) => c.branch))
          .toEqual(['feat/auth', 'pre-prod', 'dev']);

        const completedActive = await resolveOn('worklog', { type: 'completed', branch: 'dev', createdAt: at(4) });
        expect(completedActive.activeThreadCleared).toBe(true);
        await expect(adapter.getActiveThread('worklog')).resolves.toBeNull();

        const next = await resolveOn('worklog', {
          branch: 'feat/next',
          newThreadId: 'task-2',
          createdAt: at(5),
        });
        expect(next).toMatchObject({ threadCreated: true, thread: { id: 'task-2', latestBranch: 'feat/next' } });
        await expect(adapter.getActiveThread('worklog')).resolves.toMatchObject({ id: 'task-2' });

        // Completing a non-active thread by ID leaves activeThreadId intact and reports activeThreadCleared: false.
        const inactive = await seedThread({ id: 'task-3', projectId: 'worklog', createdAt: at(6) });
        const completedInactive = await recordOn(inactive.id, { type: 'completed', createdAt: at(7) });
        expect(completedInactive.activeThreadCleared).toBe(false);
        await expect(adapter.getActiveThread('worklog')).resolves.toMatchObject({ id: 'task-2' });
      });

      it('attaches a late checkpoint to the thread that already moved past it', async () => {
        await resolveOn('worklog', { newThreadId: 'done', type: 'start', createdAt: at(0) });
        await resolveOn('worklog', { type: 'completed', createdAt: at(5) });

        const late = await resolveOn('worklog', { id: 'late', newThreadId: 'phantom', createdAt: at(1) });
        expect(late).toMatchObject({ threadCreated: false, thread: { id: 'done', status: 'completed' } });
        expect(sortedIds(await adapter.listThreads())).toEqual(['done']);
      });

      it('resolves through project aliases', async () => {
        await seedProject('worklog');
        await adapter.addProjectAlias('worklog-cli', 'worklog', T0);

        const result = await resolveOn('worklog-cli', { newThreadId: 'aliased' });
        expect(result.thread.projectId).toBe('worklog');
        await expect(adapter.listProjects()).resolves.toHaveLength(1);
      });

      it('rolls back the project and thread when the checkpoint fails', async () => {
        await seedThread({ id: 'taken' });
        await recordOn('taken', { id: 'cp-taken' });

        await expect(resolveOn('rollback', { id: 'cp-taken', newThreadId: 'never' }))
          .rejects.toBeInstanceOf(ConflictError);
        await expect(resolveOn('rollback', { newThreadId: 'taken', createdAt: at(2) }))
          .rejects.toBeInstanceOf(ConflictError);
        await expect(adapter.findProject('rollback')).resolves.toBeNull();
        await expect(adapter.getThreadById('never')).resolves.toBeNull();
        await expect(adapter.getThreadById('taken')).resolves.toMatchObject({ projectId: 'worklog' });
      });
    });

    describe('checkpoint filtering and pagination', () => {
      beforeEach(async () => {
        await seedThread({ id: 'filter-thread-one' });
        await seedThread({ id: 'filter-thread-two', projectId: 'other' });
        await recordOn('filter-thread-one', {
          id: 'checkpoint-a', source: 'git', type: 'start', createdAt: '2025-01-01T00:00:00.000Z',
        });
        await recordOn('filter-thread-one', {
          id: 'checkpoint-b', source: 'agent', type: 'blocked', createdAt: '2025-01-02T00:00:00.000Z',
        });
        await recordOn('filter-thread-one', {
          id: 'checkpoint-c', source: 'agent', type: 'decision', createdAt: '2025-01-02T00:00:00.000Z',
        });
        await recordOn('filter-thread-two', {
          id: 'checkpoint-d', source: 'manual', type: 'completed', createdAt: '2025-01-03T00:00:00.000Z',
        });
      });

      it('filters by thread, project, source, and checkpoint type', async () => {
        expect(sortedIds(await adapter.listCheckpoints({ threadId: 'filter-thread-one' })))
          .toEqual(['checkpoint-a', 'checkpoint-b', 'checkpoint-c']);
        expect(sortedIds(await adapter.listCheckpoints({ projectId: 'other' })))
          .toEqual(['checkpoint-d']);
        expect(sortedIds(await adapter.listCheckpoints({ projectId: [] }))).toEqual([]);
        expect(sortedIds(await adapter.listCheckpoints({ source: 'agent' })))
          .toEqual(['checkpoint-b', 'checkpoint-c']);
        expect(sortedIds(await adapter.listCheckpoints({ type: ['start', 'completed'] })))
          .toEqual(['checkpoint-a', 'checkpoint-d']);
      });

      it('filters inclusively by since and until timestamps', async () => {
        expect(sortedIds(await adapter.listCheckpoints({ since: '2025-01-02T00:00:00.000Z' })))
          .toEqual(['checkpoint-b', 'checkpoint-c', 'checkpoint-d']);
        expect(sortedIds(await adapter.listCheckpoints({ until: '2025-01-02T00:00:00.000Z' })))
          .toEqual(['checkpoint-a', 'checkpoint-b', 'checkpoint-c']);
      });

      it('combines project and date filters for recap', async () => {
        expect(sortedIds(await adapter.listCheckpoints({
          projectId: 'worklog', since: '2025-01-02T00:00:00.000Z',
        }))).toEqual(['checkpoint-b', 'checkpoint-c']);
      });

      it('orders by timestamp and breaks equal-timestamp ties by ID', async () => {
        expect((await adapter.listCheckpoints()).map(({ id }) => id))
          .toEqual(['checkpoint-d', 'checkpoint-b', 'checkpoint-c', 'checkpoint-a']);
        expect((await adapter.listCheckpoints({ order: 'asc' })).map(({ id }) => id))
          .toEqual(['checkpoint-a', 'checkpoint-b', 'checkpoint-c', 'checkpoint-d']);
      });

      it('breaks timestamp ties by code-unit ID order, independent of locale', async () => {
        const createdAt = '2025-01-05T00:00:00.000Z';
        await recordOn('filter-thread-one', { id: 'tie-a', createdAt });
        await recordOn('filter-thread-one', { id: 'tie-B', createdAt });

        expect((await adapter.listCheckpoints({ since: createdAt })).map(({ id }) => id))
          .toEqual(['tie-B', 'tie-a']);
      });

      it('returns the last N checkpoints of a thread for handoff', async () => {
        expect(
          (await adapter.listCheckpoints({ threadId: 'filter-thread-one', limit: 2 }))
            .map(({ id }) => id),
        ).toEqual(['checkpoint-b', 'checkpoint-c']);
      });

      it('paginates without duplicating or skipping records', async () => {
        const firstPage = await adapter.listCheckpoints({ limit: 2 });
        const secondPage = await adapter.listCheckpoints({ limit: 2, offset: 2 });

        expect([...firstPage, ...secondPage].map(({ id }) => id))
          .toEqual(['checkpoint-d', 'checkpoint-b', 'checkpoint-c', 'checkpoint-a']);
      });
    });

    describe('isolation and immutability', () => {
      it('does not retain or expose mutable references', async () => {
        const thread = await seedThread();
        const { checkpoint } = await recordOn(thread.id);

        thread.title = 'mutated externally';
        Reflect.set(checkpoint, 'summary', 'mutated externally');

        expect((await adapter.getThreadById(thread.id))?.title).toBe('Seeded thread');
        expect((await adapter.getCheckpointById(checkpoint.id))?.summary)
          .not.toBe('mutated externally');
      });
    });

    describe('sync state and pull merge', () => {
      const SERVER = 'https://sync.example.test';

      it('tracks cursors and unsynced checkpoints, and preserves local activeThreadId on pull', async () => {
        const local = await seedThread({ id: 'local-t', activate: true });
        await recordOn(local.id, { id: 'local-cp', summary: 'Local work', nextStep: 'Local next', createdAt: at(1) });
        await adapter.addProjectAlias('wl-alias', 'worklog', T0);

        expect(await adapter.listProjectAliases()).toEqual([
          { alias: 'wl-alias', projectId: 'worklog', createdAt: T0 },
        ]);
        expect(await adapter.getSyncCursor(SERVER)).toEqual({ lastPullCursor: 0 });
        expect((await adapter.listUnsyncedCheckpoints(SERVER, 10)).map((c) => c.id)).toEqual(['local-cp']);

        await adapter.markCheckpointsSynced(SERVER, ['local-cp'], at(2));
        expect(await adapter.listUnsyncedCheckpoints(SERVER, 10)).toEqual([]);

        const applied = await adapter.applySyncPull(SERVER, {
          projects: [{ id: 'worklog', displayName: 'WorkLog', createdAt: T0 }],
          projectAliases: [{ alias: 'wl-remote', projectId: 'worklog', createdAt: T0 }],
          threads: [{
            id: 'remote-t',
            projectId: 'worklog',
            title: 'Phone task',
            titleUpdatedAt: at(3),
            status: 'blocked',
            latestCheckpointId: 'remote-cp',
            latestSummary: 'From phone',
            latestNextStep: 'Reply',
            createdAt: at(3),
            updatedAt: at(3),
          }],
          checkpoints: [{
            id: 'remote-cp',
            threadId: 'remote-t',
            source: 'agent',
            type: 'blocked',
            summary: 'From phone',
            nextStep: 'Reply',
            createdAt: at(3),
          }],
          cursor: 42,
        }, at(4));

        expect(applied.checkpointsInserted).toBe(1);
        expect(applied.cursor).toBe(42);
        expect(await adapter.getSyncCursor(SERVER)).toEqual({ lastPullCursor: 42, lastSyncedAt: at(4) });
        // Pulled checkpoint is marked synced so it is not pushed back.
        expect(await adapter.listUnsyncedCheckpoints(SERVER, 10)).toEqual([]);
        // Local active thread pointer stays untouched.
        expect((await adapter.getActiveThread('worklog'))?.id).toBe('local-t');
        expect((await adapter.getThreadById('remote-t'))).toMatchObject({
          status: 'blocked',
          latestNextStep: 'Reply',
        });
        expect((await adapter.findProject('wl-remote'))?.id).toBe('worklog');

        // Idempotent re-pull reports 0 inserted/upserted.
        const repull = await adapter.applySyncPull(SERVER, {
          projects: [{ id: 'worklog', displayName: 'WorkLog', createdAt: T0 }],
          projectAliases: [{ alias: 'wl-remote', projectId: 'worklog', createdAt: T0 }],
          threads: [{
            id: 'remote-t',
            projectId: 'worklog',
            title: 'Phone task',
            titleUpdatedAt: at(3),
            status: 'blocked',
            latestCheckpointId: 'remote-cp',
            latestSummary: 'From phone',
            latestNextStep: 'Reply',
            createdAt: at(3),
            updatedAt: at(3),
          }],
          checkpoints: [{
            id: 'remote-cp',
            threadId: 'remote-t',
            source: 'agent',
            type: 'blocked',
            summary: 'From phone',
            nextStep: 'Reply',
            createdAt: at(3),
          }],
          cursor: 42,
        }, at(5));
        expect(repull).toMatchObject({
          projectsUpserted: 0,
          aliasesUpserted: 0,
          threadsUpserted: 0,
          checkpointsInserted: 0,
          cursor: 42,
        });

        // Per-server isolation: second server still sees local-cp as unsynced and cursor 0.
        const OTHER_SERVER = 'https://other.example.test';
        expect(await adapter.getSyncCursor(OTHER_SERVER)).toEqual({ lastPullCursor: 0 });
        expect((await adapter.listUnsyncedCheckpoints(OTHER_SERVER, 10)).map((c) => c.id)).toEqual(['local-cp', 'remote-cp']);

        // Limit validation and cursor regression rejection.
        await expect(adapter.listUnsyncedCheckpoints(SERVER, 0)).rejects.toBeInstanceOf(ValidationError);
        await expect(adapter.applySyncPull(SERVER, {
          projects: [],
          projectAliases: [],
          threads: [],
          checkpoints: [],
          cursor: 41,
        }, at(6))).rejects.toBeInstanceOf(ValidationError);

        // Completing the local active thread remotely clears activeThreadId.
        await adapter.applySyncPull(SERVER, {
          projects: [],
          projectAliases: [],
          threads: [{
            id: 'local-t',
            projectId: 'worklog',
            title: 'Seeded thread',
            titleUpdatedAt: at(7),
            status: 'completed',
            latestCheckpointId: 'remote-done',
            latestSummary: 'Done remotely',
            createdAt: T0,
            updatedAt: at(7),
            completedAt: at(7),
          }],
          checkpoints: [{
            id: 'remote-done',
            threadId: 'local-t',
            source: 'manual',
            type: 'completed',
            summary: 'Done remotely',
            createdAt: at(7),
          }],
          cursor: 43,
        }, at(7));
        expect(await adapter.getActiveThread('worklog')).toBeNull();
      });

      it('preserves remote snapshot on paginated pull, handles alias-named project IDs, and rejects invalid/orphan rows', async () => {
        await seedProject('worklog');
        await adapter.addProjectAlias('shared', 'worklog', T0);

        // Remote project ID colliding with local alias name must still insert directly by ID.
        await adapter.applySyncPull(SERVER, {
          projects: [{ id: 'shared', displayName: 'Shared Repo', createdAt: T0 }],
          projectAliases: [],
          threads: [{
            id: 'paged-t',
            projectId: 'shared',
            title: 'Paged remote',
            titleUpdatedAt: at(2),
            status: 'blocked',
            latestCheckpointId: 'missing-on-page-1',
            latestSummary: 'Waiting on page 2',
            latestNextStep: 'Unblock',
            createdAt: at(1),
            updatedAt: at(2),
          }],
          checkpoints: [],
          cursor: 10,
        }, at(2));
        expect(await adapter.getThreadById('paged-t')).toMatchObject({
          projectId: 'shared',
          status: 'blocked',
          latestCheckpointId: 'missing-on-page-1',
          latestSummary: 'Waiting on page 2',
          latestNextStep: 'Unblock',
        });

        // Invalid completed/archived invariants fail atomically without advancing cursor.
        await expect(adapter.applySyncPull(SERVER, {
          projects: [],
          projectAliases: [],
          threads: [{
            id: 'bad-t',
            projectId: 'shared',
            title: 'Bad',
            titleUpdatedAt: at(3),
            status: 'in_progress',
            createdAt: at(3),
            updatedAt: at(3),
            archivedAt: at(3),
          }],
          checkpoints: [],
          cursor: 11,
        }, at(3))).rejects.toBeInstanceOf(ValidationError);
        expect((await adapter.getSyncCursor(SERVER)).lastPullCursor).toBe(10);

        // Orphan thread/checkpoint fails atomically without advancing cursor.
        await expect(adapter.applySyncPull(SERVER, {
          projects: [],
          projectAliases: [],
          threads: [],
          checkpoints: [{
            id: 'orphan-cp',
            threadId: 'does-not-exist',
            source: 'manual',
            type: 'progress',
            summary: 'Orphan',
            createdAt: at(3),
          }],
          cursor: 12,
        }, at(3))).rejects.toBeInstanceOf(ValidationError);
        expect((await adapter.getSyncCursor(SERVER)).lastPullCursor).toBe(10);
      });
    });
  });
};
