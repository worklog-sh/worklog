import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openApp } from '../../app.js';
import type { WorkLogConfig } from '../../config/index.js';
import {
  AUTO_SYNC_FAILURE_BACKOFF_MS,
  AUTO_SYNC_PULL_COOLDOWN_MS,
  createMcpAutoSync,
  isAutoSyncEnabled,
  readAutoSyncEntry,
  recordManualSyncSuccess,
  resolveAutoSyncStatePath,
  triggerCliAutoSync,
  updateAutoSyncEntry,
} from '../auto-sync.js';
import type { SyncFetch, SyncPushPayload } from '../types.js';
import { runSyncWorker } from '../worker.js';

const tempDirs: string[] = [];
const SYNC_URL = 'https://sync.example.test';
const SYNC_TOKEN = 'wl_sync_auto_test_secret_01234567';
const T1 = '2026-12-30T10:00:00.000Z';

const makeTempHome = (): { readonly homeDir: string; readonly dbPath: string; readonly workerPath: string } => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-autosync-'));
  tempDirs.push(homeDir);
  const workerPath = path.join(homeDir, 'worker.js');
  fs.writeFileSync(workerPath, '// stub\n', 'utf8');
  return {
    homeDir,
    dbPath: path.join(homeDir, '.worklog', 'log.db'),
    workerPath,
  };
};

const makeConfig = (dbPath: string, overrides: Partial<WorkLogConfig> = {}): WorkLogConfig => ({
  dbPath,
  archiveAfterDays: 14,
  telemetryEnabled: false,
  syncUrl: SYNC_URL,
  syncToken: SYNC_TOKEN,
  redact: true,
  ...overrides,
});

const pushOkResponse = (body: SyncPushPayload, cursor: number): Response =>
  new Response(JSON.stringify({
    cursor,
    accepted: {
      projects: body.projects?.length ?? 0,
      projectAliases: body.projectAliases?.length ?? 0,
      threads: body.threads?.length ?? 0,
      checkpoints: body.checkpoints?.length ?? 0,
    },
    duplicates: { checkpoints: 0 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  vi.useRealTimers();
});

describe('auto-sync', () => {
  it('enables auto-sync only when configured, not disabled, non-memory DB, and outside CI', () => {
    const { dbPath } = makeTempHome();
    expect(isAutoSyncEnabled(makeConfig(dbPath), {})).toBe(true);
    expect(isAutoSyncEnabled(makeConfig(dbPath, { autoSync: false }), {})).toBe(false);
    expect(isAutoSyncEnabled(makeConfig(dbPath, { syncToken: undefined }), {})).toBe(false);
    expect(isAutoSyncEnabled(makeConfig(':memory:'), {})).toBe(false);
    expect(isAutoSyncEnabled(makeConfig(dbPath), { CI: 'true' })).toBe(false);
    expect(isAutoSyncEnabled(makeConfig(dbPath), { GITHUB_ACTIONS: 'true' })).toBe(false);
  });

  it('spawns detached workers without secrets in argv, enforces cooldown/backoff/skew, and releases lock on spawn throw', () => {
    const { homeDir, dbPath, workerPath } = makeTempHome();
    const config = makeConfig(dbPath);
    const spawnCalls: Array<readonly string[]> = [];
    const spawnImpl = (_cmd: string, args: readonly string[]) => {
      spawnCalls.push(args);
      return { on: () => undefined, unref: () => undefined };
    };

    const t0 = 1_700_000_000_000;
    expect(triggerCliAutoSync('add', config, { env: {}, homeDir, cwd: homeDir }, { now: t0, spawnImpl, workerPath })).toBe(true);
    expect(spawnCalls).toHaveLength(1);
    const argText = spawnCalls[0]?.join(' ') ?? '';
    expect(argText).not.toContain(SYNC_TOKEN);
    expect(argText).not.toContain(SYNC_URL);

    // Concurrent write while locked sets dirtyAt instead of spawning a second worker.
    expect(triggerCliAutoSync('add', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + 1_000, spawnImpl, workerPath })).toBe(false);
    expect(readAutoSyncEntry(homeDir, SYNC_URL, dbPath).dirtyAt).toBe(t0 + 1_000);

    const rawState = fs.readFileSync(resolveAutoSyncStatePath(homeDir), 'utf8');
    expect(rawState).not.toContain(SYNC_TOKEN);
    expect(rawState).not.toContain(SYNC_URL);

    // Pull obeys 5m cooldown, handles backward clock skew safely, and respects backoff.
    recordManualSyncSuccess({ homeDir, syncUrl: SYNC_URL, dbPath, mode: 'pull', startedIso: T1, now: t0 });
    updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => {
      const { inFlightUntil: _i, ...rest } = cur;
      return rest;
    });
    expect(triggerCliAutoSync('status', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + 10_000, spawnImpl, workerPath })).toBe(false);
    // Backward clock skew (now < lastPullAt) must not lock pulls forever.
    expect(triggerCliAutoSync('recap', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 - 1_000, spawnImpl, workerPath })).toBe(true);

    updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => {
      const { inFlightUntil: _i, ...rest } = cur;
      return { ...rest, lastPullAt: t0, backoffUntil: t0 + AUTO_SYNC_FAILURE_BACKOFF_MS };
    });
    expect(triggerCliAutoSync('add', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + 10, spawnImpl, workerPath })).toBe(false);

    // Synchronous spawn throw must clear inFlightUntil.
    updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => {
      const { backoffUntil: _b, ...rest } = cur;
      return rest;
    });
    const throwingSpawn = () => {
      throw new Error('ENOENT');
    };
    expect(
      triggerCliAutoSync('add', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + 20, spawnImpl: throwingSpawn, workerPath }),
    ).toBe(false);
    expect(readAutoSyncEntry(homeDir, SYNC_URL, dbPath).inFlightUntil).toBeUndefined();
    expect(
      triggerCliAutoSync('status', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + AUTO_SYNC_PULL_COOLDOWN_MS + 1, spawnImpl, workerPath }),
    ).toBe(true);
  });

  it('runs trailing dirtyAt flush on both push and pull workers, honors backoff, and clears lock on disabled config', async () => {
    const { homeDir, dbPath } = makeTempHome();
    const config = makeConfig(dbPath);
    const app = await openApp(config);
    const started = await app.threads.startThread({ source: 'manual', project: 'demo', title: 'Task 1', note: 'First' });
    await app.close();

    let nowMs = Date.parse('2026-12-30T10:00:00.000Z');
    let pushCount = 0;
    const fetchPush: SyncFetch = async (_url, init) => {
      pushCount += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as SyncPushPayload;
      if (pushCount === 1) {
        const innerApp = await openApp(config, { now: () => new Date(nowMs + 1_000) });
        await innerApp.threads.record({ source: 'manual', threadId: started.thread.id, summary: 'Concurrent', status: 'in_progress' });
        await innerApp.close();
        updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => ({ ...cur, dirtyAt: nowMs + 1_000 }));
        nowMs += 2_000;
      }
      return pushOkResponse(body, pushCount);
    };

    const env = { WORKLOG_SYNC_URL: SYNC_URL, WORKLOG_SYNC_TOKEN: SYNC_TOKEN };
    await runSyncWorker(JSON.stringify({ mode: 'push', dbPath, homeDir, cwd: homeDir }), { env, fetchImpl: fetchPush, now: () => nowMs });
    expect(pushCount).toBe(2);
    const afterPush = readAutoSyncEntry(homeDir, SYNC_URL, dbPath);
    expect(afterPush.inFlightUntil).toBeUndefined();
    expect(afterPush.dirtyAt).toBeUndefined();

    // Pull worker with a queued dirtyAt must flush the pending write before releasing lock.
    const app2 = await openApp(config, { now: () => new Date(nowMs + 5_000) });
    await app2.threads.record({ source: 'manual', threadId: started.thread.id, summary: 'While pulling', status: 'in_progress' });
    await app2.close();
    updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => {
      const { lastPullAt: _p, ...rest } = cur;
      return { ...rest, dirtyAt: nowMs + 5_000 };
    });

    const pullAndPushOps: string[] = [];
    const fetchPullThenPush: SyncFetch = async (url, init) => {
      if (String(url).endsWith('/v1/sync/push')) {
        pullAndPushOps.push('push');
        return pushOkResponse(JSON.parse(String(init?.body ?? '{}')) as SyncPushPayload, 3);
      }
      pullAndPushOps.push('pull');
      return new Response(JSON.stringify({ projects: [], projectAliases: [], threads: [], checkpoints: [], cursor: 0, hasMore: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    nowMs += 6_000;
    await runSyncWorker(JSON.stringify({ mode: 'pull', dbPath, homeDir, cwd: homeDir }), {
      env,
      fetchImpl: fetchPullThenPush,
      now: () => nowMs,
    });
    expect(pullAndPushOps).toEqual(['pull', 'push']);
    expect(readAutoSyncEntry(homeDir, SYNC_URL, dbPath).dirtyAt).toBeUndefined();

    // Worker honors backoffUntil and does not issue HTTP requests.
    const fetchMustNotRun: SyncFetch = async () => {
      throw new Error('should not fetch during backoff');
    };
    updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => ({ ...cur, backoffUntil: nowMs + AUTO_SYNC_FAILURE_BACKOFF_MS }));
    await runSyncWorker(JSON.stringify({ mode: 'push', dbPath, homeDir, cwd: homeDir }), {
      env,
      fetchImpl: fetchMustNotRun,
      now: () => nowMs + 1_000,
    });

    // Disabled config clears stale lock silently.
    updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => ({ ...cur, inFlightUntil: nowMs + 60_000 }));
    await runSyncWorker(JSON.stringify({ mode: 'push', dbPath, homeDir, cwd: homeDir }), {
      env: { ...env, WORKLOG_AUTO_SYNC: '0' },
      fetchImpl: fetchMustNotRun,
      now: () => nowMs + 1_000,
    });
    expect(readAutoSyncEntry(homeDir, SYNC_URL, dbPath).inFlightUntil).toBeUndefined();
  });

  it('debounces MCP burst writes into 1 push, throttles read pulls, records backoff on errors, and flushes pending push on close', async () => {
    vi.useFakeTimers();
    const { homeDir, dbPath } = makeTempHome();
    const config = makeConfig(dbPath);
    const app = await openApp(config);
    const started = await app.threads.startThread({ source: 'agent', project: 'demo', title: 'Burst', note: 'One' });

    const calls: string[] = [];
    let shouldFail = false;
    const fetchImpl: SyncFetch = async (url, init) => {
      if (shouldFail) {
        throw new Error('offline');
      }
      if (String(url).endsWith('/v1/sync/push')) {
        calls.push('push');
        return pushOkResponse(JSON.parse(String(init?.body ?? '{}')) as SyncPushPayload, 1);
      }
      calls.push('pull');
      return new Response(JSON.stringify({ projects: [], projectAliases: [], threads: [], checkpoints: [], cursor: 0, hasMore: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    let nowMs = 1_700_000_000_000;
    const spawnedFallback = vi.fn();
    const mcpAutoSync = createMcpAutoSync({
      config,
      storage: app.storage,
      env: {},
      homeDir,
      cwd: homeDir,
      now: () => nowMs,
      fetchImpl,
      debounceMs: 3_000,
      pullCooldownMs: AUTO_SYNC_PULL_COOLDOWN_MS,
      spawnDetachedPush: spawnedFallback,
    });

    mcpAutoSync.triggerStartupPull();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual(['pull']);
    nowMs += 10_000;
    mcpAutoSync.triggerReadPull();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual(['pull']);

    await app.threads.record({ source: 'agent', threadId: started.thread.id, summary: 'Two', status: 'in_progress' });
    mcpAutoSync.schedulePush();
    await app.threads.record({ source: 'agent', threadId: started.thread.id, summary: 'Three', status: 'in_progress' });
    mcpAutoSync.schedulePush();
    mcpAutoSync.schedulePush();
    await vi.advanceTimersByTimeAsync(2_900);
    expect(calls).toEqual(['pull']);
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual(['pull', 'push']);

    // Pending push buffered at shutdown delegates to detached worker fallback.
    mcpAutoSync.schedulePush();
    await mcpAutoSync.close();
    expect(spawnedFallback).toHaveBeenCalledOnce();

    // Error sets backoff and never rejects unhandled.
    shouldFail = true;
    const failing = createMcpAutoSync({
      config,
      storage: app.storage,
      env: {},
      homeDir,
      cwd: homeDir,
      now: () => nowMs + AUTO_SYNC_PULL_COOLDOWN_MS + 10,
      fetchImpl,
      debounceMs: 100,
    });
    failing.triggerStartupPull();
    await vi.advanceTimersByTimeAsync(10);
    expect(readAutoSyncEntry(homeDir, SYNC_URL, dbPath).backoffUntil).toBeGreaterThan(nowMs);
    await failing.close();
    await app.close();
  });
});
