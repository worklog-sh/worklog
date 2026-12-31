import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from '../app.js';
import { loadConfig } from '../config/index.js';
import {
  AUTO_SYNC_FAILURE_BACKOFF_MS,
  AUTO_SYNC_TIMEOUT_MS,
  isAutoSyncEnabled,
  readAutoSyncEntry,
  updateAutoSyncEntry,
  type AutoSyncWorkerPayload,
} from './auto-sync.js';
import { runSync } from './sync-engine.js';
import type { SyncFetch } from './types.js';

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const parseWorkerPayload = (raw: string): AutoSyncWorkerPayload | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const { mode, dbPath, homeDir, cwd } = parsed;
  if (
    (mode !== 'push' && mode !== 'pull') ||
    typeof dbPath !== 'string' ||
    dbPath.trim() === '' ||
    typeof homeDir !== 'string' ||
    homeDir.trim() === '' ||
    typeof cwd !== 'string' ||
    cwd.trim() === ''
  ) {
    return null;
  }
  return { mode, dbPath, homeDir, cwd };
};

export type RunSyncWorkerOptions = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchImpl?: SyncFetch;
  readonly now?: () => number;
};

/** Executes a silent detached push or pull sync pass using credentials from config/env; never throws or logs. */
export const runSyncWorker = async (
  rawPayload: string,
  options: RunSyncWorkerOptions = {},
): Promise<void> => {
  const payload = parseWorkerPayload(rawPayload);
  if (payload === null) {
    return;
  }
  const env = options.env ?? process.env;
  const nowFn = options.now ?? (() => Date.now());
  let config;
  try {
    config = loadConfig({
      env,
      homeDir: payload.homeDir,
      cwd: payload.cwd,
      overrides: { dbPath: payload.dbPath },
    });
  } catch {
    return;
  }
  if (!isAutoSyncEnabled(config, env)) {
    if (config.syncUrl !== undefined) {
      updateAutoSyncEntry(payload.homeDir, config.syncUrl, config.dbPath, (current) => {
        const { inFlightUntil: _cleared, ...rest } = current;
        return rest;
      });
    }
    return;
  }

  const syncUrl = config.syncUrl as string;
  const syncToken = config.syncToken as string;
  let app: Awaited<ReturnType<typeof openApp>> | null = null;
  try {
    app = await openApp(config);
    if (payload.mode === 'push') {
      const startedAtMs = nowFn();
      const startedIso = new Date(startedAtMs).toISOString();
      const entry = readAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath);
      await runSync({
        storage: app.storage,
        syncUrl,
        syncToken,
        mode: 'push',
        timeoutMs: AUTO_SYNC_TIMEOUT_MS,
        ...(entry.lastPushAtIso === undefined ? {} : { sinceIso: entry.lastPushAtIso }),
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        now: () => new Date(nowFn()),
      });
      const afterFirst = updateAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath, (current) => {
        const { backoffUntil: _cleared, ...rest } = current;
        return { ...rest, lastPushAt: nowFn(), lastPushAtIso: startedIso };
      });
      if (afterFirst.dirtyAt !== undefined && afterFirst.dirtyAt >= startedAtMs) {
        const followUpIso = new Date(nowFn()).toISOString();
        await runSync({
          storage: app.storage,
          syncUrl,
          syncToken,
          mode: 'push',
          timeoutMs: AUTO_SYNC_TIMEOUT_MS,
          sinceIso: startedIso,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          now: () => new Date(nowFn()),
        });
        updateAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath, (current) => {
          const { backoffUntil: _b, dirtyAt: _d, ...rest } = current;
          return { ...rest, lastPushAt: nowFn(), lastPushAtIso: followUpIso };
        });
      }
    } else {
      await runSync({
        storage: app.storage,
        syncUrl,
        syncToken,
        mode: 'pull',
        timeoutMs: AUTO_SYNC_TIMEOUT_MS,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        now: () => new Date(nowFn()),
      });
      updateAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath, (current) => {
        const { backoffUntil: _cleared, ...rest } = current;
        return { ...rest, lastPullAt: nowFn() };
      });
    }
  } catch {
    try {
      updateAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath, (current) => ({
        ...current,
        backoffUntil: nowFn() + AUTO_SYNC_FAILURE_BACKOFF_MS,
      }));
    } catch {
      // Never surface background sync state failures.
    }
  } finally {
    try {
      updateAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath, (current) => {
        const { inFlightUntil: _cleared, ...rest } = current;
        return rest;
      });
    } catch {
      // Best-effort lock release.
    }
    if (app !== null) {
      await app.close().catch(() => undefined);
    }
  }
};

const isMainModule = (): boolean => {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  }
};

if (isMainModule()) {
  const rawPayload = process.argv[2] ?? '';
  void runSyncWorker(rawPayload);
}
