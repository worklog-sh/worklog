import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StorageAdapter } from '../adapter.js';
import { ConflictError, NotFoundError } from '../errors.js';
import type { Checkpoint, Thread } from '../types.js';

export type ContractTestFactory = {
  create: () => Promise<StorageAdapter> | StorageAdapter;
  cleanup?: () => Promise<void> | void;
};

let sequence = 0;

function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

function makeThread(overrides: Partial<Thread> = {}): Thread {
  const id = overrides.id ?? nextId('thread');
  const now = new Date().toISOString();

  return {
    id,
    project: 'worklog',
    title: `Thread ${id}`,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeCheckpoint(
  threadId: string,
  overrides: Partial<Checkpoint> = {},
): Checkpoint {
  const id = overrides.id ?? nextId('checkpoint');

  return {
    id,
    threadId,
    source: 'manual',
    type: 'progress',
    summary: `Checkpoint ${id}`,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function sortedIds<T extends { id: string }>(items: readonly T[]): string[] {
  return items.map(({ id }) => id).sort();
}

export function runStorageAdapterContractTests(
  adapterName: string,
  factory: ContractTestFactory,
): void {
  describe(`${adapterName} storage adapter contract`, () => {
    let adapter: StorageAdapter;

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
        const thread = makeThread();
        await adapter.upsertThread(thread);

        await adapter.init();
        expect(await adapter.getThreadById(thread.id)).toEqual(thread);

        await adapter.close();
        await adapter.close();
      });
    });

    describe('threads', () => {
      it('inserts and retrieves a thread by ID', async () => {
        const thread = makeThread();

        await expect(adapter.upsertThread(thread)).resolves.toEqual(thread);
        await expect(adapter.getThreadById(thread.id)).resolves.toEqual(thread);
      });

      it('updates mutable fields for an existing thread ID', async () => {
        const original = makeThread({ branch: 'main' });
        await adapter.upsertThread(original);

        const updated: Thread = {
          ...original,
          createdAt: '2025-01-03T00:00:00.000Z',
          project: 'worklog-cli',
          title: 'Updated title',
          status: 'paused',
          branch: 'feature/storage',
          updatedAt: '2025-01-02T00:00:00.000Z',
        };

        await adapter.upsertThread(updated);
        await expect(adapter.getThreadById(original.id)).resolves.toEqual({
          ...updated,
          createdAt: original.createdAt,
        });
      });

      it('creates a thread once and never overwrites an existing one', async () => {
        const thread = makeThread({ status: 'blocked' });

        await expect(adapter.createThread(thread)).resolves.toEqual(thread);
        await expect(
          adapter.createThread({ ...thread, title: 'Overwritten', status: 'active' }),
        ).rejects.toBeInstanceOf(ConflictError);
        await expect(adapter.getThreadById(thread.id)).resolves.toEqual(thread);
      });

      it('returns null for a missing thread', async () => {
        await expect(adapter.getThreadById('missing')).resolves.toBeNull();
      });

      it('filters threads by status, status arrays, project, and branch', async () => {
        const threads = [
          makeThread({
            id: 'thread-active',
            project: 'worklog',
            status: 'active',
            branch: 'main',
          }),
          makeThread({
            id: 'thread-blocked',
            project: 'worklog',
            status: 'blocked',
            branch: 'feature/storage',
          }),
          makeThread({
            id: 'thread-paused',
            project: 'other',
            status: 'paused',
            branch: 'main',
          }),
        ];
        await Promise.all(threads.map((thread) => adapter.upsertThread(thread)));

        expect(sortedIds(await adapter.listThreads({ status: 'active' }))).toEqual([
          'thread-active',
        ]);
        expect(
          sortedIds(await adapter.listThreads({ status: ['blocked', 'paused'] })),
        ).toEqual(['thread-blocked', 'thread-paused']);
        expect(sortedIds(await adapter.listThreads({ project: 'worklog' }))).toEqual([
          'thread-active',
          'thread-blocked',
        ]);
        expect(
          sortedIds(await adapter.listThreads({ branch: 'main' })),
        ).toEqual(['thread-active', 'thread-paused']);
      });

      it('lists threads by most recent update, then by ID', async () => {
        await adapter.upsertThread(makeThread({
          id: 'order-b',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-02T00:00:00.000Z',
        }));
        await adapter.upsertThread(makeThread({
          id: 'order-c',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }));
        await adapter.upsertThread(makeThread({
          id: 'order-a',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-02T00:00:00.000Z',
        }));

        expect((await adapter.listThreads({ project: 'worklog' })).map(({ id }) => id)).toEqual([
          'order-a',
          'order-b',
          'order-c',
        ]);
      });

      it('archives only finished threads older than the provided cutoff', async () => {
        const finishedAt = '2025-01-01T00:00:00.000Z';
        const thread = makeThread({
          id: 'stale-finished',
          status: 'finished',
          createdAt: finishedAt,
          updatedAt: finishedAt,
        });
        const atCutoff = makeThread({
          id: 'finished-at-cutoff',
          status: 'finished',
          createdAt: '2025-01-02T00:00:00.000Z',
          updatedAt: '2025-01-02T00:00:00.000Z',
        });
        await adapter.upsertThread(thread);
        await adapter.upsertThread(atCutoff);

        await expect(
          adapter.archiveFinishedThreads('2025-01-02T00:00:00.000Z'),
        ).resolves.toBe(1);
        await expect(adapter.getThreadById(thread.id)).resolves.toMatchObject({ status: 'archived' });
        await expect(adapter.getThreadById(atCutoff.id)).resolves.toMatchObject({
          status: 'finished',
        });
        await expect(
          adapter.archiveFinishedThreads('2025-01-02T00:00:00.000Z'),
        ).resolves.toBe(0);
      });
    });

    describe('append-only checkpoints', () => {
      it('persists and retrieves optional fields', async () => {
        const thread = makeThread();
        await adapter.upsertThread(thread);
        const checkpoint = makeCheckpoint(thread.id, {
          source: 'agent',
          type: 'handoff',
          nextStep: 'Continue the storage adapter work.',
        });

        await expect(adapter.appendCheckpoint(checkpoint)).resolves.toEqual(checkpoint);
        await expect(adapter.getCheckpointById(checkpoint.id)).resolves.toEqual(checkpoint);
      });

      it('rejects duplicate checkpoint IDs', async () => {
        const thread = makeThread();
        await adapter.upsertThread(thread);
        const checkpoint = makeCheckpoint(thread.id);
        await adapter.appendCheckpoint(checkpoint);

        await expect(adapter.appendCheckpoint(checkpoint)).rejects.toBeInstanceOf(
          ConflictError,
        );
      });

      it('rejects checkpoints referencing a missing thread', async () => {
        await expect(
          adapter.appendCheckpoint(makeCheckpoint('missing-thread')),
        ).rejects.toBeInstanceOf(NotFoundError);
      });

      it('updates thread status and updatedAt for checkpoint transitions', async () => {
        const baseTimestamp = Date.now() - 4 * 60 * 1000;
        const timestamp = new Date(baseTimestamp).toISOString();
        const thread = makeThread({
          id: 'transition-thread',
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        await adapter.upsertThread(thread);

        const blockedAt = new Date(baseTimestamp + 60 * 1000).toISOString();
        await adapter.appendCheckpoint(
          makeCheckpoint(thread.id, {
            id: 'blocked-checkpoint',
            type: 'blocked',
            createdAt: blockedAt,
          }),
        );
        await expect(adapter.getThreadById(thread.id)).resolves.toMatchObject({
          status: 'blocked',
          updatedAt: blockedAt,
        });

        const resumedAt = new Date(baseTimestamp + 2 * 60 * 1000).toISOString();
        await adapter.appendCheckpoint(
          makeCheckpoint(thread.id, {
            id: 'progress-checkpoint',
            type: 'progress',
            createdAt: resumedAt,
          }),
        );
        await expect(adapter.getThreadById(thread.id)).resolves.toMatchObject({
          status: 'active',
          updatedAt: resumedAt,
        });

        const finishedAt = new Date(baseTimestamp + 3 * 60 * 1000).toISOString();
        await adapter.appendCheckpoint(
          makeCheckpoint(thread.id, {
            id: 'finished-checkpoint',
            type: 'finished',
            createdAt: finishedAt,
          }),
        );
        await expect(adapter.getThreadById(thread.id)).resolves.toMatchObject({
          status: 'finished',
          updatedAt: finishedAt,
        });
      });

      it('does not let an older checkpoint overwrite a newer thread status', async () => {
        const thread = makeThread({
          status: 'active',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        });
        await adapter.upsertThread(thread);
        const finished = makeCheckpoint(thread.id, {
          type: 'finished',
          createdAt: '2025-01-03T00:00:00.000Z',
        });
        const oldBlocked = makeCheckpoint(thread.id, {
          type: 'blocked',
          createdAt: '2025-01-02T00:00:00.000Z',
        });

        await adapter.appendCheckpoint(finished);
        await adapter.appendCheckpoint(oldBlocked);

        await expect(adapter.getThreadById(thread.id)).resolves.toMatchObject({
          status: 'finished',
          updatedAt: finished.createdAt,
        });
        await expect(adapter.getCheckpointById(oldBlocked.id)).resolves.toEqual(oldBlocked);
      });

      it('keeps the original and new checkpoints retrievable', async () => {
        const thread = makeThread();
        await adapter.upsertThread(thread);
        const original = makeCheckpoint(thread.id, { id: 'original-checkpoint' });
        const correction = makeCheckpoint(thread.id, {
          id: 'additional-checkpoint',
          type: 'decision',
        });

        await adapter.appendCheckpoint(original);
        await adapter.appendCheckpoint(correction);

        await expect(adapter.getCheckpointById(original.id)).resolves.toEqual(original);
        await expect(adapter.getCheckpointById(correction.id)).resolves.toEqual(correction);
      });
    });

    describe('checkpoint filtering and pagination', () => {
      let firstThread: Thread;
      let secondThread: Thread;
      let checkpoints: Checkpoint[];

      beforeEach(async () => {
        firstThread = makeThread({ id: 'filter-thread-one' });
        secondThread = makeThread({ id: 'filter-thread-two', project: 'other' });
        await adapter.upsertThread(firstThread);
        await adapter.upsertThread(secondThread);

        checkpoints = [
          makeCheckpoint(firstThread.id, {
            id: 'checkpoint-a',
            source: 'git',
            type: 'start',
            createdAt: '2025-01-01T00:00:00.000Z',
          }),
          makeCheckpoint(firstThread.id, {
            id: 'checkpoint-b',
            source: 'agent',
            type: 'blocked',
            createdAt: '2025-01-02T00:00:00.000Z',
          }),
          makeCheckpoint(firstThread.id, {
            id: 'checkpoint-c',
            source: 'agent',
            type: 'decision',
            createdAt: '2025-01-02T00:00:00.000Z',
          }),
          makeCheckpoint(secondThread.id, {
            id: 'checkpoint-d',
            source: 'manual',
            type: 'finished',
            createdAt: '2025-01-03T00:00:00.000Z',
          }),
        ];
        await Promise.all(checkpoints.map((checkpoint) => adapter.appendCheckpoint(checkpoint)));
      });

      it('filters by thread, source, and checkpoint type', async () => {
        expect(
          sortedIds(await adapter.listCheckpoints({ threadId: firstThread.id })),
        ).toEqual(['checkpoint-a', 'checkpoint-b', 'checkpoint-c']);
        expect(
          sortedIds(await adapter.listCheckpoints({ source: 'agent' })),
        ).toEqual(['checkpoint-b', 'checkpoint-c']);
        expect(
          sortedIds(await adapter.listCheckpoints({ type: ['start', 'finished'] })),
        ).toEqual(['checkpoint-a', 'checkpoint-d']);
      });

      it('filters inclusively by since and until timestamps', async () => {
        expect(
          sortedIds(
            await adapter.listCheckpoints({ since: '2025-01-02T00:00:00.000Z' }),
          ),
        ).toEqual(['checkpoint-b', 'checkpoint-c', 'checkpoint-d']);
        expect(
          sortedIds(
            await adapter.listCheckpoints({ until: '2025-01-02T00:00:00.000Z' }),
          ),
        ).toEqual(['checkpoint-a', 'checkpoint-b', 'checkpoint-c']);
      });

      it('orders by timestamp and breaks equal-timestamp ties by ID', async () => {
        expect((await adapter.listCheckpoints()).map(({ id }) => id)).toEqual([
          'checkpoint-d',
          'checkpoint-b',
          'checkpoint-c',
          'checkpoint-a',
        ]);
        expect(
          (await adapter.listCheckpoints({ order: 'asc' })).map(({ id }) => id),
        ).toEqual([
          'checkpoint-a',
          'checkpoint-b',
          'checkpoint-c',
          'checkpoint-d',
        ]);
      });

      it('breaks timestamp ties by code-unit ID order, independent of locale', async () => {
        const createdAt = '2025-01-05T00:00:00.000Z';
        await adapter.appendCheckpoint(
          makeCheckpoint(firstThread.id, { id: 'tie-a', createdAt }),
        );
        await adapter.appendCheckpoint(
          makeCheckpoint(firstThread.id, { id: 'tie-B', createdAt }),
        );

        expect(
          (await adapter.listCheckpoints({ since: createdAt })).map(({ id }) => id),
        ).toEqual(['tie-B', 'tie-a']);
      });

      it('paginates without duplicating or skipping records', async () => {
        const firstPage = await adapter.listCheckpoints({ limit: 2 });
        const secondPage = await adapter.listCheckpoints({ limit: 2, offset: 2 });

        expect([...firstPage, ...secondPage].map(({ id }) => id)).toEqual([
          'checkpoint-d',
          'checkpoint-b',
          'checkpoint-c',
          'checkpoint-a',
        ]);
      });
    });

    describe('isolation and immutability', () => {
      it('does not retain mutable references from persisted inputs', async () => {
        const thread = makeThread();
        await adapter.upsertThread(thread);
        const checkpoint = makeCheckpoint(thread.id);
        await adapter.appendCheckpoint(checkpoint);

        thread.title = 'mutated externally';
        Reflect.set(checkpoint, 'summary', 'mutated externally');

        const storedThread = await adapter.getThreadById(thread.id);
        const storedCheckpoint = await adapter.getCheckpointById(checkpoint.id);

        expect(storedThread?.title).not.toBe('mutated externally');
        expect(storedCheckpoint?.summary).not.toBe('mutated externally');
      });
    });
  });
}
