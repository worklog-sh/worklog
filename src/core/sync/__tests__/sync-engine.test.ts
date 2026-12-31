import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../../storage/memory-adapter.js';
import { SyncError, createSyncClient, generateSyncToken, runSync, type SyncFetch, type SyncPushPayload } from '../index.js';

const SERVER_URL = 'https://sync.example.test';
const TOKEN = 'wl_sync_secret_token_do_not_leak';
const T1 = '2026-12-30T10:00:00.000Z';
const T2 = '2026-12-30T10:05:00.000Z';

const captureSyncError = async (fn: () => Promise<unknown>): Promise<SyncError> => {
  try {
    await fn();
  } catch (error) {
    if (error instanceof SyncError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected SyncError to be thrown.');
};

describe('runSync', () => {
  it('batches pushes within maxBatchItems, omits activeThreadId, and pulls across multiple pages', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    await storage.ensureProject({
      key: 'worklog',
      displayName: 'WorkLog',
      remoteUrl: 'https://user:secret@github.com/worklog-sh/worklog.git',
    }, T1);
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
      expect(init?.redirect).toBe('error');
      const target = String(url);
      if (target.endsWith('/v1/sync/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as SyncPushPayload;
        pushedPayloads.push(body);
        expect(JSON.stringify(body)).not.toContain('activeThreadId');
        expect(JSON.stringify(body)).not.toContain('user:secret');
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
    expect(await storage.listUnsyncedCheckpoints(SERVER_URL, 10)).toEqual([]);
    expect((await storage.getActiveThread('worklog'))?.id).toBe('t1');
    expect((await storage.getThreadById('phone-t'))?.status).toBe('blocked');
    await storage.close();
  });

  it('maps HTTP, timeout, protocol, acceptance mismatch, cursor regression, and truncation errors safely', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.init();

    const authErr = await captureSyncError(() =>
      runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'pull', fetchImpl: async () => new Response(`bad ${TOKEN}`, { status: 401 }) }),
    );
    expect(authErr.code).toBe('SYNC_AUTH');
    expect(authErr.message).not.toContain(TOKEN);

    expect((await captureSyncError(() =>
      runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'pull', fetchImpl: async () => new Response('', { status: 403 }) }),
    )).code).toBe('SYNC_AUTH');

    expect((await captureSyncError(() =>
      runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'pull', fetchImpl: async () => new Response('', { status: 413 }) }),
    )).code).toBe('SYNC_PAYLOAD_TOO_LARGE');

    expect((await captureSyncError(() =>
      runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'pull', fetchImpl: async () => new Response('', { status: 429 }) }),
    )).code).toBe('SYNC_QUOTA');

    expect((await captureSyncError(() =>
      runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'pull', fetchImpl: async () => new Response('', { status: 500 }) }),
    )).code).toBe('SYNC_HTTP');

    expect((await captureSyncError(() =>
      runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'pull', fetchImpl: async () => new Response('{bad', { status: 200 }) }),
    )).code).toBe('SYNC_PROTOCOL');

    const timeoutErr = await captureSyncError(() =>
      runSync({
        storage,
        syncUrl: SERVER_URL,
        syncToken: TOKEN,
        mode: 'pull',
        fetchImpl: async () => {
          const error = new Error('timed out');
          error.name = 'TimeoutError';
          throw error;
        },
      }),
    );
    expect(timeoutErr.code).toBe('SYNC_NETWORK');
    expect(timeoutErr.message).toBe('Sync request timed out.');

    // Rejects pull page truncation when maxPullPages is hit while hasMore is still true.
    expect((await captureSyncError(() =>
      runSync({
        storage,
        syncUrl: SERVER_URL,
        syncToken: TOKEN,
        mode: 'pull',
        maxPullPages: 1,
        fetchImpl: async () => new Response(JSON.stringify({
          projects: [],
          projectAliases: [],
          threads: [],
          checkpoints: [],
          cursor: 5,
          hasMore: true,
        }), { status: 200, headers: { 'content-type': 'application/json' } }),
      }),
    )).code).toBe('SYNC_PROTOCOL');

    // Rejects cursor regression even when hasMore is false.
    expect((await captureSyncError(() =>
      runSync({
        storage,
        syncUrl: SERVER_URL,
        syncToken: TOKEN,
        mode: 'pull',
        fetchImpl: async () => new Response(JSON.stringify({
          projects: [],
          projectAliases: [],
          threads: [],
          checkpoints: [],
          cursor: 4,
          hasMore: false,
        }), { status: 200, headers: { 'content-type': 'application/json' } }),
      }),
    )).code).toBe('SYNC_PROTOCOL');

    // Rejects push acceptance count mismatch without marking checkpoint synced.
    await storage.ensureProject({ key: 'p1', displayName: 'P1' }, T1);
    await storage.createThread({ id: 't1', projectId: 'p1', title: 'T1', createdAt: T1 });
    await storage.recordCheckpoint({
      checkpoint: { id: 'cp-1', source: 'manual', type: 'progress', summary: 'One', createdAt: T1 },
      target: { kind: 'thread', threadId: 't1' },
    });
    expect((await captureSyncError(() =>
      runSync({
        storage,
        syncUrl: SERVER_URL,
        syncToken: TOKEN,
        mode: 'push',
        fetchImpl: async () => new Response(JSON.stringify({
          cursor: 1,
          accepted: { projects: 0, projectAliases: 0, threads: 0, checkpoints: 0 },
          duplicates: { checkpoints: 0 },
        }), { status: 200, headers: { 'content-type': 'application/json' } }),
      }),
    )).code).toBe('SYNC_PROTOCOL');
    expect((await storage.listUnsyncedCheckpoints(SERVER_URL, 10)).map((c) => c.id)).toEqual(['cp-1']);

    await storage.close();
  });

  it('coalesces small pushes into 1 request and filters unchanged parents when sinceIso is set', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    await storage.ensureProject({ key: 'old-proj', displayName: 'Old' }, T1);
    await storage.createThread({ id: 'old-t', projectId: 'old-proj', title: 'Old task', createdAt: T1 });
    await storage.recordCheckpoint({
      checkpoint: { id: 'old-cp', source: 'manual', type: 'progress', summary: 'Old note', createdAt: T1 },
      target: { kind: 'thread', threadId: 'old-t' },
    });
    await storage.markCheckpointsSynced(SERVER_URL, ['old-cp'], T1);

    let pushCalls = 0;
    const payloads: SyncPushPayload[] = [];
    const fetchImpl: SyncFetch = async (_url, init) => {
      pushCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as SyncPushPayload;
      payloads.push(body);
      return new Response(JSON.stringify({
        cursor: pushCalls,
        accepted: {
          projects: body.projects?.length ?? 0,
          projectAliases: body.projectAliases?.length ?? 0,
          threads: body.threads?.length ?? 0,
          checkpoints: body.checkpoints?.length ?? 0,
        },
        duplicates: { checkpoints: 0 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const empty = await runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'push', sinceIso: T2, fetchImpl });
    expect(pushCalls).toBe(0);
    expect(empty.pushed).toEqual({ projects: 0, projectAliases: 0, threads: 0, checkpoints: 0, duplicateCheckpoints: 0 });

    const t3 = '2026-12-30T10:10:00.000Z';
    await storage.ensureProject({ key: 'new-proj', displayName: 'New' }, t3);
    await storage.createThread({ id: 'new-t', projectId: 'new-proj', title: 'New task', createdAt: t3 });
    await storage.recordCheckpoint({
      checkpoint: { id: 'new-cp', source: 'manual', type: 'progress', summary: 'New note', createdAt: t3 },
      target: { kind: 'thread', threadId: 'new-t' },
    });
    const delta = await runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'push', sinceIso: T2, fetchImpl });
    expect(pushCalls).toBe(1);
    expect(delta.pushed.checkpoints).toBe(1);
    expect(payloads[0]?.projects?.map((p) => p.id)).toEqual(['new-proj']);
    expect(payloads[0]?.threads?.map((t) => t.id)).toEqual(['new-t']);
    expect(payloads[0]?.checkpoints?.map((c) => c.id)).toEqual(['new-cp']);

    expect((await captureSyncError(() =>
      runSync({ storage, syncUrl: SERVER_URL, syncToken: TOKEN, mode: 'push', sinceIso: 'not-a-timestamp', fetchImpl }),
    )).code).toBe('SYNC_PROTOCOL');
    await storage.close();
  });

  it('generates wl_sync_ tokens and handles pairing code responses and 404/401 errors', async () => {
    const generated = generateSyncToken();
    expect(generated).toMatch(/^wl_sync_[A-Za-z0-9_-]{43}$/);

    const okClient = createSyncClient({
      syncUrl: SERVER_URL,
      syncToken: TOKEN,
      fetchImpl: async (url, init) => {
        expect(String(url)).toBe(`${SERVER_URL}/v1/sync/pair-code`);
        expect(init?.method).toBe('POST');
        expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
        return new Response(JSON.stringify({
          code: 'ABCD-EFGH',
          expiresAt: T2,
          expiresIn: 180,
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      },
    });
    expect(await okClient.createPairCode()).toEqual({
      code: 'ABCD-EFGH',
      expiresAt: T2,
      expiresIn: 180,
    });

    const oldServer = createSyncClient({
      syncUrl: SERVER_URL,
      syncToken: TOKEN,
      fetchImpl: async () => new Response(`RAW_BODY_${TOKEN}`, { status: 404 }),
    });
    const notFoundErr = await captureSyncError(() => oldServer.createPairCode());
    expect(notFoundErr.code).toBe('SYNC_HTTP');
    expect(notFoundErr.message).toContain('Update your worklog-sync server');
    expect(notFoundErr.message).not.toContain(TOKEN);
    expect(notFoundErr.message).not.toContain('RAW_BODY_');

    const unauthServer = createSyncClient({
      syncUrl: SERVER_URL,
      syncToken: TOKEN,
      fetchImpl: async () => new Response(`RAW_BODY_${TOKEN}`, { status: 401 }),
    });
    const authErr = await captureSyncError(() => unauthServer.createPairCode());
    expect(authErr.code).toBe('SYNC_AUTH');
    expect(authErr.message).not.toContain(TOKEN);
    expect(authErr.message).not.toContain('RAW_BODY_');

    const ansiPayload = createSyncClient({
      syncUrl: SERVER_URL,
      syncToken: TOKEN,
      fetchImpl: async () => new Response(JSON.stringify({
        code: 'ABCD\u001b[31mEFGH',
        expiresAt: T2,
        expiresIn: 180,
      }), { status: 201 }),
    });
    expect((await captureSyncError(() => ansiPayload.createPairCode())).code).toBe('SYNC_PROTOCOL');

    const badPayload = createSyncClient({
      syncUrl: SERVER_URL,
      syncToken: TOKEN,
      fetchImpl: async () => new Response(JSON.stringify({ code: 'x' }), { status: 201 }),
    });
    expect((await captureSyncError(() => badPayload.createPairCode())).code).toBe('SYNC_PROTOCOL');
  });
});
