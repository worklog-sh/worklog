import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../../storage/memory-adapter.js';
import { SyncError, runSync, type SyncFetch, type SyncPushPayload } from '../index.js';

const SERVER_URL = 'https://sync.example.test';
const TOKEN = 'wl_sync_secret_token_do_not_leak';
const T1 = '2026-12-30T10:00:00.000Z';
const T2 = '2026-12-30T10:05:00.000Z';

describe('runSync', () => {
  it('batches pushes within maxBatchItems, omits activeThreadId, and pulls across multiple pages', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    await storage.ensureProject({ key: 'worklog', displayName: 'WorkLog' }, T1);
    await storage.createThread({ id: 't1', projectId: 'worklog', title: 'Sync test', activate: true, createdAt: T1 });
    for (let i = 1; i <= 3; i += 1) {
      await storage.recordCheckpoint({
        checkpoint: {
          id: `cp-${i}`,
          source: 'manual',
          type: 'progress',
          summary: `Step ${i}`,
          createdAt: new Date(Date.parse(T1) + i * 60_000).toISOString(),
        },
        target: { kind: 'thread', threadId: 't1' },
      });
    }

    const pushedPayloads: SyncPushPayload[] = [];
    let pullCalls = 0;
    const fetchImpl: SyncFetch = async (url, init) => {
      const target = String(url);
      if (target.endsWith('/v1/sync/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as SyncPushPayload;
        pushedPayloads.push(body);
        expect(JSON.stringify(body)).not.toContain('activeThreadId');
        return new Response(JSON.stringify({
          cursor: pushedPayloads.length,
          accepted: {
            projects: body.projects?.length ?? 0,
            projectAliases: body.projectAliases?.length ?? 0,
            threads: body.threads?.length ?? 0,
            checkpoints: body.checkpoints?.length ?? 0,
          },
          duplicates: { checkpoints: 0 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      pullCalls += 1;
      if (pullCalls === 1) {
        return new Response(JSON.stringify({
          projects: [{ id: 'worklog', displayName: 'WorkLog', createdAt: T1 }],
          projectAliases: [],
          threads: [{
            id: 'phone-t',
            projectId: 'worklog',
            title: 'Phone research',
            titleUpdatedAt: T2,
            status: 'in_progress',
            createdAt: T2,
            updatedAt: T2,
          }],
          checkpoints: [],
          cursor: 10,
          hasMore: true,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        projects: [{ id: 'worklog', displayName: 'WorkLog', createdAt: T1 }],
        projectAliases: [],
        threads: [{
          id: 'phone-t',
          projectId: 'worklog',
          title: 'Phone research',
          titleUpdatedAt: T2,
          status: 'blocked',
          latestCheckpointId: 'phone-cp',
          latestSummary: 'Needs input',
          latestNextStep: 'Check pricing',
          createdAt: T2,
          updatedAt: T2,
        }],
        checkpoints: [{
          id: 'phone-cp',
          threadId: 'phone-t',
          source: 'agent',
          type: 'blocked',
          status: 'blocked',
          summary: 'Needs input',
          nextStep: 'Check pricing',
          createdAt: T2,
        }],
        cursor: 11,
        hasMore: false,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const result = await runSync({
      storage,
      syncUrl: SERVER_URL,
      syncToken: TOKEN,
      mode: 'both',
      fetchImpl,
      maxBatchItems: 2,
      pullLimit: 2,
    });

    expect(result.pushed.checkpoints).toBe(3);
    expect(result.pulled.pages).toBe(2);
    expect(result.pulled.checkpoints).toBe(1);
    expect(result.cursor).toBe(11);
    // All local checkpoints are marked synced after push.
    expect(await storage.listUnsyncedCheckpoints(SERVER_URL, 10)).toEqual([]);
    // Local active thread stayed 't1'.
    expect((await storage.getActiveThread('worklog'))?.id).toBe('t1');
    expect((await storage.getThreadById('phone-t'))?.status).toBe('blocked');
    await storage.close();
  });

  it('maps 401 and 429 to safe SyncError without leaking token', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.init();

    const unauthFetch: SyncFetch = async () => new Response(`bad ${TOKEN}`, { status: 401 });
    try {
      await runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'pull', fetchImpl: unauthFetch });
      throw new Error('Expected SyncError');
    } catch (error) {
      expect(error).toBeInstanceOf(SyncError);
      expect((error as SyncError).code).toBe('SYNC_AUTH');
      expect((error as Error).message).not.toContain(TOKEN);
    }

    const quotaFetch: SyncFetch = async () => new Response('quota', { status: 429 });
    await expect(
      runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'pull', fetchImpl: quotaFetch }),
    ).rejects.toMatchObject({ code: 'SYNC_QUOTA' });
    await storage.close();
  });
});
