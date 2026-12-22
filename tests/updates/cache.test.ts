import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_INTERVAL_MS,
  CLI_NOTIFY_INTERVAL_MS,
  FAILURE_BACKOFF_MS,
  MCP_NOTIFY_INTERVAL_MS,
  MCP_RECHECK_INTERVAL_MS,
  createMcpUpdateNotifier,
  emptyUpdateCache,
  mergeUpdateCache,
  readUpdateCache,
  resolveUpdateCachePath,
  shouldNotifyCli,
  shouldNotifyMcp,
  shouldRefreshCache,
} from '../../src/core/updates/index.js';

describe('updates/cache', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-update-cache-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('resolves default path under ~/.worklog/update-check.json and honors WORKLOG_UPDATE_CACHE_PATH', () => {
    expect(resolveUpdateCachePath({}, tempDir)).toBe(path.join(tempDir, '.worklog', 'update-check.json'));
    const custom = path.join(tempDir, 'custom', 'cache.json');
    expect(resolveUpdateCachePath({ WORKLOG_UPDATE_CACHE_PATH: custom }, tempDir)).toBe(custom);
  });

  it('falls back to an all-null cache on missing, corrupt, non-object, or tampered JSON', () => {
    const missing = path.join(tempDir, 'missing.json');
    expect(readUpdateCache(missing)).toEqual(emptyUpdateCache());

    const corrupt = path.join(tempDir, 'corrupt.json');
    fs.writeFileSync(corrupt, '{ not valid json');
    expect(readUpdateCache(corrupt)).toEqual(emptyUpdateCache());

    const arrayJson = path.join(tempDir, 'array.json');
    fs.writeFileSync(arrayJson, '[]');
    expect(readUpdateCache(arrayJson)).toEqual(emptyUpdateCache());

    const tampered = path.join(tempDir, 'tampered.json');
    fs.writeFileSync(
      tampered,
      JSON.stringify({
        lastCheckedAt: 'not-a-number',
        lastAttemptAt: -5,
        latestVersion: '0.1.1\u001b[31m',
        lastNotifiedAt: 1000,
        lastNotifiedVersion: '0.1.1',
        lastMcpNotifiedAt: Number.POSITIVE_INFINITY,
        lastMcpNotifiedVersion: '0.1.1`id`',
      }),
    );
    expect(readUpdateCache(tampered)).toEqual({
      lastCheckedAt: null,
      lastAttemptAt: null,
      latestVersion: null,
      lastNotifiedAt: 1000,
      lastNotifiedVersion: '0.1.1',
      lastMcpNotifiedAt: null,
      lastMcpNotifiedVersion: null,
    });
  });

  it('writes atomically with 0o600 permissions, zero leftover .tmp files, and preserves unrelated fields', () => {
    const cachePath = path.join(tempDir, '.worklog', 'update-check.json');

    mergeUpdateCache(cachePath, () => ({
      lastNotifiedAt: 1_000,
      lastNotifiedVersion: '0.1.1',
      lastMcpNotifiedAt: 2_000,
      lastMcpNotifiedVersion: '0.1.1',
    }));

    // Simulate background worker completing later: must not clobber CLI or MCP notice fields.
    mergeUpdateCache(cachePath, () => ({
      lastCheckedAt: 5_000,
      lastAttemptAt: 5_000,
      latestVersion: '0.1.2',
    }));

    expect(readUpdateCache(cachePath)).toEqual({
      lastCheckedAt: 5_000,
      lastAttemptAt: 5_000,
      latestVersion: '0.1.2',
      lastNotifiedAt: 1_000,
      lastNotifiedVersion: '0.1.1',
      lastMcpNotifiedAt: 2_000,
      lastMcpNotifiedVersion: '0.1.1',
    });

    const entries = fs.readdirSync(path.dirname(cachePath));
    expect(entries).toEqual(['update-check.json']);

    if (process.platform !== 'win32') {
      const mode = fs.statSync(cachePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it('enforces 24h check TTL and 1h failure backoff', () => {
    const now = 1_700_000_000_000;
    const empty = emptyUpdateCache();
    expect(shouldRefreshCache(empty, now)).toBe(true);

    // Recent failed attempt (lastCheckedAt still null) backs off for 1h.
    expect(shouldRefreshCache({ ...empty, lastAttemptAt: now - FAILURE_BACKOFF_MS + 1 }, now)).toBe(false);
    expect(shouldRefreshCache({ ...empty, lastAttemptAt: now - FAILURE_BACKOFF_MS }, now)).toBe(true);

    // Fresh successful check does not refresh until 24h elapses.
    const fresh = { ...empty, lastCheckedAt: now - CHECK_INTERVAL_MS + 1, lastAttemptAt: now - CHECK_INTERVAL_MS + 1 };
    expect(shouldRefreshCache(fresh, now)).toBe(false);
    const stale = { ...empty, lastCheckedAt: now - CHECK_INTERVAL_MS, lastAttemptAt: now - CHECK_INTERVAL_MS };
    expect(shouldRefreshCache(stale, now)).toBe(true);
  });

  it('tracks independent 24h CLI and 7d MCP cooldowns and re-notifies immediately on a newer version', () => {
    const now = 1_700_000_000_000;
    const base = {
      ...emptyUpdateCache(),
      latestVersion: '0.1.1',
      lastNotifiedAt: now - CLI_NOTIFY_INTERVAL_MS + 1_000,
      lastNotifiedVersion: '0.1.1',
      lastMcpNotifiedAt: now - MCP_NOTIFY_INTERVAL_MS + 1_000,
      lastMcpNotifiedVersion: '0.1.1',
    };

    // Within cooldowns for 0.1.1 -> both suppressed.
    expect(shouldNotifyCli(base, '0.1.0', now)).toBe(false);
    expect(shouldNotifyMcp(base, '0.1.0', now)).toBe(false);

    // After 24h -> CLI notifies again, MCP still within 7d cooldown.
    const afterOneDay = now + 2_000;
    expect(shouldNotifyCli(base, '0.1.0', afterOneDay)).toBe(true);
    expect(
      shouldNotifyMcp(
        { ...base, lastMcpNotifiedAt: now - CLI_NOTIFY_INTERVAL_MS },
        '0.1.0',
        now,
      ),
    ).toBe(false);

    // After 7d -> MCP notifies again.
    expect(shouldNotifyMcp(base, '0.1.0', now + 2_000)).toBe(true);

    // Newer version (0.1.2) bypasses cooldown immediately on both channels.
    const newerRelease = { ...base, latestVersion: '0.1.2' };
    expect(shouldNotifyCli(newerRelease, '0.1.0', now)).toBe(true);
    expect(shouldNotifyMcp(newerRelease, '0.1.0', now)).toBe(true);

    // Already on latest or newer -> never notifies.
    expect(shouldNotifyCli(newerRelease, '0.1.2', now)).toBe(false);
    expect(shouldNotifyMcp(newerRelease, '0.2.0', now)).toBe(false);
  });

  it('throttles pending MCP disk reads to 15s intervals and caps pending checks at 3 per process', () => {
    const cachePath = path.join(tempDir, 'mcp-throttle.json');
    let clock = 1_700_000_000_000;
    const notifier = createMcpUpdateNotifier({
      currentVersion: '0.1.0',
      packageName: '@worklog-sh/worklog',
      env: { WORKLOG_UPDATE_CACHE_PATH: cachePath },
      homeDir: tempDir,
      now: () => clock,
    });

    // Check #1 (missing cache -> pending).
    expect(notifier.consumeHintForTool('read_logs')).toBeNull();

    // Populate cache immediately, but within 15s throttle -> still skipped without reading disk.
    mergeUpdateCache(cachePath, () => ({ lastCheckedAt: clock, lastAttemptAt: clock, latestVersion: '0.1.1' }));
    clock += MCP_RECHECK_INTERVAL_MS - 1;
    expect(notifier.consumeHintForTool('read_logs')).toBeNull();

    // Once 15s elapses, check #2 reads disk and surfaces the hint once.
    clock += 1;
    expect(notifier.consumeHintForTool('read_logs')).toMatchObject({ current: '0.1.0', latest: '0.1.1' });
    // Session is now done; further calls return null even after advancing time.
    clock += MCP_RECHECK_INTERVAL_MS * 10;
    expect(notifier.consumeHintForTool('start_thread')).toBeNull();

    // Fresh notifier hitting missing cache 3 times stops checking after the 3rd pending check.
    const cappedPath = path.join(tempDir, 'mcp-capped.json');
    let clock2 = 1_700_000_000_000;
    const capped = createMcpUpdateNotifier({
      currentVersion: '0.1.0',
      packageName: '@worklog-sh/worklog',
      env: { WORKLOG_UPDATE_CACHE_PATH: cappedPath },
      homeDir: tempDir,
      now: () => clock2,
    });
    expect(capped.consumeHintForTool('read_logs')).toBeNull();
    clock2 += MCP_RECHECK_INTERVAL_MS;
    expect(capped.consumeHintForTool('read_logs')).toBeNull();
    clock2 += MCP_RECHECK_INTERVAL_MS;
    expect(capped.consumeHintForTool('read_logs')).toBeNull();

    // Now write a newer version; the cap of 3 pending checks has been reached so it stays silent.
    mergeUpdateCache(cappedPath, () => ({ lastCheckedAt: clock2, lastAttemptAt: clock2, latestVersion: '0.1.1' }));
    clock2 += MCP_RECHECK_INTERVAL_MS;
    expect(capped.consumeHintForTool('read_logs')).toBeNull();

    // Stale cache with an already-notified 0.1.1 stays pending so an in-flight worker updating to 0.1.2 can surface.
    const stalePath = path.join(tempDir, 'mcp-stale-renotify.json');
    let clock3 = 1_700_000_000_000;
    mergeUpdateCache(stalePath, () => ({
      lastCheckedAt: clock3 - CHECK_INTERVAL_MS - 1_000,
      lastAttemptAt: clock3,
      latestVersion: '0.1.1',
      lastMcpNotifiedAt: clock3 - 60_000,
      lastMcpNotifiedVersion: '0.1.1',
    }));
    const staleNotifier = createMcpUpdateNotifier({
      currentVersion: '0.1.0',
      packageName: '@worklog-sh/worklog',
      env: { WORKLOG_UPDATE_CACHE_PATH: stalePath },
      homeDir: tempDir,
      now: () => clock3,
    });
    expect(staleNotifier.consumeHintForTool('read_logs')).toBeNull();
    mergeUpdateCache(stalePath, () => ({
      lastCheckedAt: clock3,
      lastAttemptAt: clock3,
      latestVersion: '0.1.2',
    }));
    clock3 += MCP_RECHECK_INTERVAL_MS;
    expect(staleNotifier.consumeHintForTool('read_logs')).toMatchObject({ current: '0.1.0', latest: '0.1.2' });
  });

  it('notifies get_handoff immediately for a newer latestVersion despite the 7d MCP cooldown', () => {
    const cachePath = path.join(tempDir, 'mcp-handoff-newer.json');
    const now = 1_700_000_000_000;
    mergeUpdateCache(cachePath, () => ({
      lastCheckedAt: now,
      lastAttemptAt: now,
      latestVersion: '0.1.2',
      lastMcpNotifiedAt: now - 60_000,
      lastMcpNotifiedVersion: '0.1.1',
    }));
    const notifier = createMcpUpdateNotifier({
      currentVersion: '0.1.0',
      packageName: '@worklog-sh/worklog',
      env: { WORKLOG_UPDATE_CACHE_PATH: cachePath },
      homeDir: tempDir,
      now: () => now,
    });
    expect(notifier.consumeHintForTool('get_handoff')).toMatchObject({ current: '0.1.0', latest: '0.1.2' });
    expect(readUpdateCache(cachePath).lastMcpNotifiedVersion).toBe('0.1.2');
  });

  it.each(['EPERM', 'EBUSY'])('retries the cache rename on transient %s locks and then succeeds', (code) => {
    const cachePath = path.join(tempDir, 'retry.json');
    const realRename = fs.renameSync;
    let calls = 0;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      calls += 1;
      if (calls < 3) {
        throw Object.assign(new Error('locked'), { code });
      }
      realRename(from, to);
    });
    try {
      mergeUpdateCache(cachePath, () => ({ latestVersion: '0.1.5' }));
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(3);
    expect(readUpdateCache(cachePath).latestVersion).toBe('0.1.5');
    expect(fs.readdirSync(tempDir)).toEqual(['retry.json']);
  });

  it('gives up after a bounded number of lock retries, stays silent, and removes the .tmp file', () => {
    const cachePath = path.join(tempDir, 'locked.json');
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    });
    try {
      expect(() => mergeUpdateCache(cachePath, () => ({ latestVersion: '0.1.5' }))).not.toThrow();
      expect(spy).toHaveBeenCalledTimes(5);
    } finally {
      spy.mockRestore();
    }
    expect(fs.readdirSync(tempDir)).toEqual([]);
  });

  it('does not retry non-lock rename errors', () => {
    const cachePath = path.join(tempDir, 'enoent.json');
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('nope'), { code: 'ENOSPC' });
    });
    try {
      mergeUpdateCache(cachePath, () => ({ latestVersion: '0.1.5' }));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    expect(fs.readdirSync(tempDir)).toEqual([]);
  });
});
