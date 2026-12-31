import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from '../app.js';
import { loadConfig } from '../config/index.js';
import {
  AUTO_SYNC_FAILURE_BACKOFF_MS,
  AUTO_SYNC_PULL_COOLDOWN_MS,
  AUTO_SYNC_TIMEOUT_MS,
  isAutoSyncEnabled,
  isBackoffActive,
  isPullOnCooldown,
  readAutoSyncEntry,
  updateAutoSyncEntry,
  type AutoSyncEntry,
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

const safeUpdate = (
  homeDir: string,
  syncUrl: string,
  dbPath: string,
  updater: (current: AutoSyncEntry) => AutoSyncEntry,
): AutoSyncEntry | undefined => {
  try {
    return updateAutoSyncEntry(homeDir, syncUrl, dbPath, updater);
  } catch {
    return undefined;
  }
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
      safeUpdate(payload.homeDir, config.syncUrl, config.dbPath, (current) => {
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
    const initialEntry = readAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath);
    const entryNow = nowFn();
    if (isBackoffActive(initialEntry, entryNow)) {
      return;
    }
    if (payload.mode === 'pull' && isPullOnCooldown(initialEntry, entryNow, AUTO_SYNC_PULL_COOLDOWN_MS)) {
      return;
    }

    app = await openApp(config, { now: () => new Date(nowFn()) });

    const runPushPass = async (sinceIso: string | undefined): Promise<{ readonly startedAtMs: number; readonly startedIso: string }> => {
      const startedAtMs = nowFn();
      const startedIso = new Date(startedAtMs).toISOString();
      await runSync({
        storage: app!.storage,
        syncUrl,
        syncToken,
        mode: 'push',
        timeoutMs: AUTO_SYNC_TIMEOUT_MS,
        ...(sinceIso === undefined ? {} : { sinceIso }),
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        now: () => new Date(nowFn()),
      });
      safeUpdate(payload.homeDir, syncUrl, config.dbPath, (current) => {
        const { backoffUntil: _b, dirtyAt, ...rest } = current;
        const keepDirty = dirtyAt !== undefined && dirtyAt >= startedAtMs;
        return {
          ...rest,
          ...(keepDirty ? { dirtyAt } : {}),
          lastPushAt: nowFn(),
          lastPushAtIso: startedIso,
        };
      });
      return { startedAtMs, startedIso };
    };

    if (payload.mode === 'push') {
      const first = await runPushPass(initialEntry.lastPushAtIso);
      const afterFirst = readAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath);
      if (afterFirst.dirtyAt !== undefined && afterFirst.dirtyAt >= first.startedAtMs) {
        await runPushPass(first.startedIso);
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
      safeUpdate(payload.homeDir, syncUrl, config.dbPath, (current) => {
        const { backoffUntil: _cleared, ...rest } = current;
        return { ...rest, lastPullAt: nowFn() };
      });
      const afterPull = readAutoSyncEntry(payload.homeDir, syncUrl, config.dbPath);
      if (afterPull.dirtyAt !== undefined) {
        await runPushPass(afterPull.lastPushAtIso);
      }
    }
  } catch {
    safeUpdate(payload.homeDir, syncUrl, config.dbPath, (current) => ({
      ...current,
      backoffUntil: nowFn() + AUTO_SYNC_FAILURE_BACKOFF_MS,
    }));
  } finally {
    safeUpdate(payload.homeDir, syncUrl, config.dbPath, (current) => {
      const { inFlightUntil: _cleared, ...rest } = current;
      return rest;
    });
    if (app !== null) {
      await app.close().catch(() => undefined);
    }
  }
};

const normalizeFsPath = (value: string): string => {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

const isMainModule = (): boolean => {
  const entry = process.argv[1];
  if (entry === undefined || entry.trim() === '') {
    return false;
  }
  const current = fileURLToPath(import.meta.url);
  try {
    return normalizeFsPath(fs.realpathSync(entry)) === normalizeFsPath(fs.realpathSync(current));
  } catch {
    return normalizeFsPath(entry) === normalizeFsPath(current);
  }
};

if (isMainModule()) {
  const rawPayload = process.argv[2] ?? '';
  runSyncWorker(rawPayload)
    .catch(() => undefined)
    .finally(() => {
      process.exitCode = 0;
    });
}
