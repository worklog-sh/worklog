import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StorageAdapter } from '../../storage/contracts.js';
import type { WorkLogConfig } from '../config/index.js';
import { runSync } from './sync-engine.js';
import type { SyncFetch, SyncMode } from './types.js';

export const AUTO_SYNC_STATE_FILE = 'sync-auto.json';
export const AUTO_SYNC_PULL_COOLDOWN_MS = 300_000;
export const AUTO_SYNC_FAILURE_BACKOFF_MS = 300_000;
export const AUTO_SYNC_LOCK_TTL_MS = 60_000;
export const AUTO_SYNC_MCP_DEBOUNCE_MS = 3_000;
export const AUTO_SYNC_TIMEOUT_MS = 5_000;

const WRITE_COMMANDS = new Set(['add', 'start', 'done']);
const READ_COMMANDS = new Set(['status', 'daily', 'handoff', 'read', 'recap']);
const TRUE_ENV_VALUES = new Set(['1', 'true']);
const RENAME_RETRY_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY']);
const RENAME_MAX_ATTEMPTS = 5;
const RENAME_RETRY_DELAY_MS = 15;
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
const ISO_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export type AutoSyncWorkerMode = 'push' | 'pull';

export type AutoSyncWorkerPayload = {
  readonly mode: AutoSyncWorkerMode;
  readonly dbPath: string;
  readonly homeDir: string;
  readonly cwd: string;
};

export type AutoSyncEntry = {
  readonly lastPushAt?: number;
  readonly lastPushAtIso?: string;
  readonly lastPullAt?: number;
  readonly backoffUntil?: number;
  readonly inFlightUntil?: number;
  readonly dirtyAt?: number;
};

export type AutoSyncState = Readonly<Record<string, AutoSyncEntry>>;

export type AutoSyncSpawn = (command: string, args: readonly string[], options: {
  readonly cwd: string;
  readonly detached: boolean;
  readonly stdio: 'ignore';
  readonly windowsHide: boolean;
}) => { on(event: 'error', listener: () => void): unknown; unref(): void };

export type McpAutoSync = {
  triggerStartupPull(): void;
  triggerReadPull(): void;
  schedulePush(): void;
  close(): Promise<void>;
};

const sleepSync = (ms: number): void => {
  Atomics.wait(SLEEP_CELL, 0, 0, ms);
};

const isTransientLockError = (error: unknown): boolean => {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    && RENAME_RETRY_CODES.has(error.code);
};

const renameWithRetry = (from: string, to: string): void => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= RENAME_MAX_ATTEMPTS || !isTransientLockError(error)) {
        throw error;
      }
      sleepSync(RENAME_RETRY_DELAY_MS * attempt);
    }
  }
};

const isFiniteTimestamp = (value: unknown): value is number => {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
};

const isCanonicalIso = (value: unknown): value is string => {
  if (typeof value !== 'string' || !ISO_UTC_TIMESTAMP.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
};

const sanitizeEntry = (raw: unknown): AutoSyncEntry => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }
  const record = raw as Record<string, unknown>;
  return {
    ...(isFiniteTimestamp(record.lastPushAt) ? { lastPushAt: record.lastPushAt } : {}),
    ...(isCanonicalIso(record.lastPushAtIso) ? { lastPushAtIso: record.lastPushAtIso } : {}),
    ...(isFiniteTimestamp(record.lastPullAt) ? { lastPullAt: record.lastPullAt } : {}),
    ...(isFiniteTimestamp(record.backoffUntil) ? { backoffUntil: record.backoffUntil } : {}),
    ...(isFiniteTimestamp(record.inFlightUntil) ? { inFlightUntil: record.inFlightUntil } : {}),
    ...(isFiniteTimestamp(record.dirtyAt) ? { dirtyAt: record.dirtyAt } : {}),
  };
};

const isCiEnv = (env: Readonly<Record<string, string | undefined>>): boolean => {
  const ci = env.CI?.trim().toLowerCase();
  const gha = env.GITHUB_ACTIONS?.trim().toLowerCase();
  return (ci !== undefined && TRUE_ENV_VALUES.has(ci)) || (gha !== undefined && TRUE_ENV_VALUES.has(gha));
};

export const isAutoSyncEnabled = (
  config: WorkLogConfig,
  env: Readonly<Record<string, string | undefined>>,
): boolean => {
  return (
    config.syncUrl !== undefined &&
    config.syncToken !== undefined &&
    config.autoSync !== false &&
    config.dbPath !== ':memory:' &&
    !isCiEnv(env)
  );
};

export const isPullOnCooldown = (entry: AutoSyncEntry, now: number, cooldownMs: number): boolean => {
  return entry.lastPullAt !== undefined && now >= entry.lastPullAt && now - entry.lastPullAt < cooldownMs;
};

export const isBackoffActive = (entry: AutoSyncEntry, now: number): boolean => {
  return (
    entry.backoffUntil !== undefined &&
    entry.backoffUntil > now &&
    entry.backoffUntil - now <= AUTO_SYNC_FAILURE_BACKOFF_MS * 2
  );
};

export const isLockActive = (entry: AutoSyncEntry, now: number): boolean => {
  return (
    entry.inFlightUntil !== undefined &&
    entry.inFlightUntil > now &&
    entry.inFlightUntil - now <= AUTO_SYNC_LOCK_TTL_MS * 2
  );
};

export const resolveAutoSyncStatePath = (homeDir: string): string => {
  return path.join(homeDir, '.worklog', AUTO_SYNC_STATE_FILE);
};

export const autoSyncStateKey = (syncUrl: string, dbPath: string): string => {
  const normalizedUrl = syncUrl.replace(/\/+$/, '');
  const normalizedDb = process.platform === 'win32' ? dbPath.toLowerCase() : dbPath;
  return createHash('sha256').update(`${normalizedUrl}\0${normalizedDb}`, 'utf8').digest('hex').slice(0, 16);
};

export const readAutoSyncState = (statePath: string): AutoSyncState => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const clean: Record<string, AutoSyncEntry> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      clean[key] = sanitizeEntry(value);
    }
    return clean;
  } catch {
    return {};
  }
};

export const readAutoSyncEntry = (homeDir: string, syncUrl: string, dbPath: string): AutoSyncEntry => {
  const state = readAutoSyncState(resolveAutoSyncStatePath(homeDir));
  return state[autoSyncStateKey(syncUrl, dbPath)] ?? {};
};

const writeAutoSyncStateAtomic = (statePath: string, state: AutoSyncState): void => {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const suffix = randomBytes(6).toString('hex');
  const tempPath = path.join(dir, `.${AUTO_SYNC_STATE_FILE}.${process.pid}.${suffix}.tmp`);
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    if (process.platform !== 'win32') {
      fs.chmodSync(tempPath, 0o600);
    }
    renameWithRetry(tempPath, statePath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
    throw error;
  }
};

export const updateAutoSyncEntry = (
  homeDir: string,
  syncUrl: string,
  dbPath: string,
  updater: (current: AutoSyncEntry) => AutoSyncEntry,
): AutoSyncEntry => {
  const statePath = resolveAutoSyncStatePath(homeDir);
  const state = readAutoSyncState(statePath);
  const key = autoSyncStateKey(syncUrl, dbPath);
  const next = updater(state[key] ?? {});
  writeAutoSyncStateAtomic(statePath, { ...state, [key]: next });
  return next;
};

const safeUpdateEntry = (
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

export const recordManualSyncSuccess = (options: {
  readonly homeDir: string;
  readonly syncUrl: string;
  readonly dbPath: string;
  readonly mode: SyncMode;
  readonly startedIso: string;
  readonly now?: number;
}): void => {
  const now = options.now ?? Date.now();
  updateAutoSyncEntry(options.homeDir, options.syncUrl, options.dbPath, (current) => {
    const { backoffUntil: _cleared, ...rest } = current;
    return {
      ...rest,
      ...(options.mode === 'both' || options.mode === 'push'
        ? { lastPushAt: now, lastPushAtIso: options.startedIso }
        : {}),
      ...(options.mode === 'both' || options.mode === 'pull' ? { lastPullAt: now } : {}),
    };
  });
};

const resolveWorkerPath = (): string => {
  return fileURLToPath(new URL('./worker.js', import.meta.url));
};

const spawnDetachedWorker = (
  payload: AutoSyncWorkerPayload,
  spawnImpl: AutoSyncSpawn = spawn,
  workerPath: string = resolveWorkerPath(),
): boolean => {
  if (!fs.existsSync(workerPath)) {
    return false;
  }
  try {
    const child = spawnImpl(process.execPath, [workerPath, JSON.stringify(payload)], {
      cwd: os.tmpdir(),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {
      // Best-effort background sync must never surface spawn failures.
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
};

export type TriggerCliAutoSyncDeps = {
  readonly now?: number;
  readonly spawnImpl?: AutoSyncSpawn;
  readonly workerPath?: string;
};

/** Spawns a detached background sync worker for CLI write/read commands when eligible. */
export const triggerCliAutoSync = (
  commandName: string,
  config: WorkLogConfig,
  ctx: {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly homeDir: string;
    readonly cwd: string;
  },
  deps: TriggerCliAutoSyncDeps = {},
): boolean => {
  try {
    const mode: AutoSyncWorkerMode | undefined = WRITE_COMMANDS.has(commandName)
      ? 'push'
      : READ_COMMANDS.has(commandName)
        ? 'pull'
        : undefined;
    if (mode === undefined || !isAutoSyncEnabled(config, ctx.env)) {
      return false;
    }
    const syncUrl = config.syncUrl as string;
    const now = deps.now ?? Date.now();
    const entry = readAutoSyncEntry(ctx.homeDir, syncUrl, config.dbPath);

    if (isBackoffActive(entry, now)) {
      return false;
    }
    if (mode === 'pull' && isPullOnCooldown(entry, now, AUTO_SYNC_PULL_COOLDOWN_MS)) {
      return false;
    }
    if (isLockActive(entry, now)) {
      if (mode === 'push') {
        safeUpdateEntry(ctx.homeDir, syncUrl, config.dbPath, (current) => ({ ...current, dirtyAt: now }));
      }
      return false;
    }

    updateAutoSyncEntry(ctx.homeDir, syncUrl, config.dbPath, (current) => ({
      ...current,
      inFlightUntil: now + AUTO_SYNC_LOCK_TTL_MS,
    }));

    const spawned = spawnDetachedWorker(
      { mode, dbPath: config.dbPath, homeDir: ctx.homeDir, cwd: ctx.cwd },
      deps.spawnImpl,
      deps.workerPath,
    );
    if (!spawned) {
      safeUpdateEntry(ctx.homeDir, syncUrl, config.dbPath, (current) => {
        const { inFlightUntil: _cleared, ...rest } = current;
        return rest;
      });
    }
    return spawned;
  } catch {
    return false;
  }
};

export type CreateMcpAutoSyncOptions = {
  readonly config: WorkLogConfig;
  readonly storage: StorageAdapter;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly cwd: string;
  readonly now?: () => number;
  readonly fetchImpl?: SyncFetch;
  readonly debounceMs?: number;
  readonly pullCooldownMs?: number;
  readonly failureBackoffMs?: number;
  readonly spawnDetachedPush?: () => void;
};

/** Creates a silent, debounced in-process auto-sync coordinator for long-lived MCP servers. */
export const createMcpAutoSync = (options: CreateMcpAutoSyncOptions): McpAutoSync => {
  const nowFn = options.now ?? (() => Date.now());
  const debounceMs = options.debounceMs ?? AUTO_SYNC_MCP_DEBOUNCE_MS;
  const pullCooldownMs = options.pullCooldownMs ?? AUTO_SYNC_PULL_COOLDOWN_MS;
  const failureBackoffMs = options.failureBackoffMs ?? AUTO_SYNC_FAILURE_BACKOFF_MS;

  let closed = false;
  let pendingPush = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activePromise: Promise<void> | null = null;

  const isEnabled = (): boolean => !closed && isAutoSyncEnabled(options.config, options.env);

  const readEntry = (): AutoSyncEntry => {
    return readAutoSyncEntry(options.homeDir, options.config.syncUrl as string, options.config.dbPath);
  };

  const clearTimer = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const runPull = async (): Promise<void> => {
    if (!isEnabled() || activePromise !== null) {
      return;
    }
    const syncUrl = options.config.syncUrl as string;
    const syncToken = options.config.syncToken as string;
    const now = nowFn();
    const entry = readEntry();
    if (isBackoffActive(entry, now) || isLockActive(entry, now)) {
      return;
    }
    if (isPullOnCooldown(entry, now, pullCooldownMs)) {
      return;
    }
    safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({
      ...current,
      inFlightUntil: now + AUTO_SYNC_LOCK_TTL_MS,
    }));
    try {
      await runSync({
        storage: options.storage,
        syncUrl,
        syncToken,
        mode: 'pull',
        timeoutMs: AUTO_SYNC_TIMEOUT_MS,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        now: () => new Date(nowFn()),
      });
      safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => {
        const { backoffUntil: _cleared, ...rest } = current;
        return { ...rest, lastPullAt: nowFn() };
      });
    } catch {
      safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({
        ...current,
        backoffUntil: nowFn() + failureBackoffMs,
      }));
    } finally {
      safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => {
        const { inFlightUntil: _cleared, ...rest } = current;
        return rest;
      });
    }
  };

  const flushPush = async (): Promise<void> => {
    if (!isEnabled()) {
      return;
    }
    const syncUrl = options.config.syncUrl as string;
    const syncToken = options.config.syncToken as string;
    while (pendingPush && !closed) {
      const now = nowFn();
      const entry = readEntry();
      if (isBackoffActive(entry, now)) {
        pendingPush = false;
        return;
      }
      if (isLockActive(entry, now)) {
        safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({ ...current, dirtyAt: now }));
        pendingPush = false;
        return;
      }
      pendingPush = false;
      const startedIso = new Date(now).toISOString();
      safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({
        ...current,
        inFlightUntil: now + AUTO_SYNC_LOCK_TTL_MS,
      }));
      try {
        await runSync({
          storage: options.storage,
          syncUrl,
          syncToken,
          mode: 'push',
          timeoutMs: AUTO_SYNC_TIMEOUT_MS,
          ...(entry.lastPushAtIso === undefined ? {} : { sinceIso: entry.lastPushAtIso }),
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          now: () => new Date(nowFn()),
        });
        safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => {
          const { backoffUntil: _cleared, ...rest } = current;
          return { ...rest, lastPushAt: nowFn(), lastPushAtIso: startedIso };
        });
      } catch {
        safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({
          ...current,
          backoffUntil: nowFn() + failureBackoffMs,
        }));
        return;
      } finally {
        safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => {
          const { inFlightUntil: _cleared, ...rest } = current;
          return rest;
        });
      }
    }
  };

  const startOperation = (task: () => Promise<void>): void => {
    if (activePromise !== null) {
      return;
    }
    const promise = task()
      .catch(() => undefined)
      .finally(() => {
        if (activePromise === promise) {
          activePromise = null;
        }
        if (!closed && pendingPush && debounceTimer === null) {
          scheduleTimer();
        }
      });
    activePromise = promise;
  };

  const scheduleTimer = (): void => {
    clearTimer();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      startOperation(flushPush);
    }, debounceMs);
    debounceTimer.unref();
  };

  return {
    triggerStartupPull(): void {
      try {
        startOperation(runPull);
      } catch {
        // Keep MCP startup silent.
      }
    },

    triggerReadPull(): void {
      try {
        startOperation(runPull);
      } catch {
        // Keep MCP tool calls unaffected.
      }
    },

    schedulePush(): void {
      try {
        if (!isEnabled()) {
          return;
        }
        pendingPush = true;
        if (activePromise === null) {
          scheduleTimer();
        }
      } catch {
        // Keep MCP writes unaffected.
      }
    },

    async close(): Promise<void> {
      closed = true;
      clearTimer();
      if (activePromise !== null) {
        await activePromise.catch(() => undefined);
      }
      if (pendingPush && isAutoSyncEnabled(options.config, options.env)) {
        pendingPush = false;
        const syncUrl = options.config.syncUrl as string;
        const now = nowFn();
        const entry = readEntry();
        if (isBackoffActive(entry, now)) {
          return;
        }
        if (isLockActive(entry, now)) {
          safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({ ...current, dirtyAt: now }));
          return;
        }
        const spawnFallback = options.spawnDetachedPush ?? (() => {
          safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({
            ...current,
            inFlightUntil: now + AUTO_SYNC_LOCK_TTL_MS,
          }));
          const spawned = spawnDetachedWorker({
            mode: 'push',
            dbPath: options.config.dbPath,
            homeDir: options.homeDir,
            cwd: options.cwd,
          });
          if (!spawned) {
            safeUpdateEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => {
              const { inFlightUntil: _cleared, ...rest } = current;
              return rest;
            });
          }
        });
        try {
          spawnFallback();
        } catch {
          // Best-effort flush on shutdown.
        }
      }
    },
  };
};
