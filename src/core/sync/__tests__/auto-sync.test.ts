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

  it('spawns detached workers without secrets in argv, enforces pull cooldown/backoff, and coalesces dirty pushes', () => {
    const { homeDir, dbPath, workerPath } = makeTempHome();
    const config = makeConfig(dbPath);
    const spawnCalls: Array<readonly string[]> = [];
    const spawnImpl = (_cmd: string, args: readonly string[]) => {
      spawnCalls.push(args);
      return { on: () => undefined, unref: () => undefined };
    };

    const t0 = 1_700_000_000_000;
    // Write command spawns push worker without leaking syncToken or syncUrl in argv.
    expect(triggerCliAutoSync('add', config, { env: {}, homeDir, cwd: homeDir }, { now: t0, spawnImpl, workerPath })).toBe(true);
    expect(spawnCalls).toHaveLength(1);
    const argText = spawnCalls[0]?.join(' ') ?? '';
    expect(argText).not.toContain(SYNC_TOKEN);
    expect(argText).not.toContain(SYNC_URL);

    // Concurrent write while locked marks dirtyAt instead of spawning a duplicate worker.
    expect(triggerCliAutoSync('add', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + 1_000, spawnImpl, workerPath })).toBe(false);
    expect(spawnCalls).toHaveLength(1);
    expect(readAutoSyncEntry(homeDir, SYNC_URL, dbPath).dirtyAt).toBe(t0 + 1_000);

    // State file stores hashed keys only (never raw URL or token).
    const rawState = fs.readFileSync(resolveAutoSyncStatePath(homeDir), 'utf8');
    expect(rawState).not.toContain(SYNC_TOKEN);
    expect(rawState).not.toContain(SYNC_URL);

    // Pull obeys 5m cooldown and failure backoff.
    recordManualSyncSuccess({ homeDir, syncUrl: SYNC_URL, dbPath, mode: 'pull', startedIso: T1, now: t0 });
    updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => {
      const { inFlightUntil: _i, ...rest } = cur;
      return rest;
    });
    expect(triggerCliAutoSync('status', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + 10_000, spawnImpl, workerPath })).toBe(false);
    expect(
      triggerCliAutoSync('status', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + AUTO_SYNC_PULL_COOLDOWN_MS + 1, spawnImpl, workerPath }),
    ).toBe(true);

    updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => {
      const { inFlightUntil: _i, ...rest } = cur;
      return { ...rest, backoffUntil: t0 + AUTO_SYNC_PULL_COOLDOWN_MS + AUTO_SYNC_FAILURE_BACKOFF_MS };
    });
    expect(
      triggerCliAutoSync('add', config, { env: {}, homeDir, cwd: homeDir }, { now: t0 + AUTO_SYNC_PULL_COOLDOWN_MS + 10, spawnImpl, workerPath }),
    ).toBe(false);
  });

  it('runs detached worker push incrementally, handles trailing dirtyAt, and records backoff on failure', async () => {
    const { homeDir, dbPath } = makeTempHome();
    const config = makeConfig(dbPath);
    const app = await openApp(config);
    await app.threads.startThread({ source: 'manual', project: 'demo', title: 'Task 1', note: 'First' });
    await app.close();

    let pushCount = 0;
    const fetchOk: SyncFetch = async (_url, init) => {
      pushCount += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as SyncPushPayload;
      // Simulate another write arriving during the first push.
      if (pushCount === 1) {
        updateAutoSyncEntry(homeDir, SYNC_URL, dbPath, (cur) => ({ ...cur, dirtyAt: Date.now() + 10 }));
      }
      return new Response(JSON.stringify({
        cursor: pushCount,
        accepted: {
          projects: body.projects?.length ?? 0,
          projectAliases: body.projectAliases?.length ?? 0,
          threads: body.threads?.length ?? 0,
          checkpoints: body.checkpoints?.length ?? 0,
        },
        duplicates: { checkpoints: 0 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const env = { WORKLOG_SYNC_URL: SYNC_URL, WORKLOG_SYNC_TOKEN: SYNC_TOKEN };
    await runSyncWorker(JSON.stringify({ mode: 'push', dbPath, homeDir, cwd: homeDir }), { env, fetchImpl: fetchOk });
    const entry = readAutoSyncEntry(homeDir, SYNC_URL, dbPath);
    expect(pushCount).toBe(1);
    expect(entry.inFlightUntil).toBeUndefined();
    expect(entry.dirtyAt).toBeUndefined();
    expect(entry.lastPushAtIso).toBeDefined();

    // Failing worker swallows error, releases lock, and sets 5m backoff.
    const fetchFail: SyncFetch = async () => {
      throw new Error('offline');
    };
    await runSyncWorker(JSON.stringify({ mode: 'pull', dbPath, homeDir, cwd: homeDir }), {
      env,
      fetchImpl: fetchFail,
      now: () => 5_000,
    });
    const failed = readAutoSyncEntry(homeDir, SYNC_URL, dbPath);
    expect(failed.inFlightUntil).toBeUndefined();
    expect(failed.backoffUntil).toBe(5_000 + AUTO_SYNC_FAILURE_BACKOFF_MS);
  });

  it('debounces MCP burst writes into 1 push, throttles read pulls, and flushes pending push on close', async () => {
    vi.useFakeTimers();
    const { homeDir, dbPath } = makeTempHome();
    const config = makeConfig(dbPath);
    const app = await openApp(config);
    const started = await app.threads.startThread({ source: 'agent', project: 'demo', title: 'Burst', note: 'One' });

    const calls: string[] = [];
    const fetchImpl: SyncFetch = async (url, init) => {
      const target = String(url);
      if (target.endsWith('/v1/sync/push')) {
        calls.push('push');
        const body = JSON.parse(String(init?.body ?? '{}')) as SyncPushPayload;
        return new Response(JSON.stringify({
          cursor: 1,
          accepted: {
            projects: body.projects?.length ?? 0,
            projectAliases: body.projectAliases?.length ?? 0,
            threads: body.threads?.length ?? 0,
            checkpoints: body.checkpoints?.length ?? 0,
          },
          duplicates: { checkpoints: 0 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      calls.push('pull');
      return new Response(JSON.stringify({
        projects: [],
        projectAliases: [],
        threads: [],
        checkpoints: [],
        cursor: 0,
        hasMore: false,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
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

    // Startup pull fires once; immediate read pull is throttled by cooldown.
    mcpAutoSync.triggerStartupPull();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual(['pull']);
    nowMs += 10_000;
    mcpAutoSync.triggerReadPull();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual(['pull']);

    // Three rapid writes coalesce into a single debounced push POST.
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
    await app.close();
  });
});
