import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const READ_COMMANDS = new Set(['status', 'daily', 'handoff', 'read']);
const TRUE_ENV_VALUES = new Set(['1', 'true']);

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

export const resolveAutoSyncStatePath = (homeDir: string): string => {
  return path.join(homeDir, '.worklog', AUTO_SYNC_STATE_FILE);
};

export const autoSyncStateKey = (syncUrl: string, dbPath: string): string => {
  const normalizedUrl = syncUrl.replace(/\/+$/, '');
  return createHash('sha256').update(`${normalizedUrl}\0${dbPath}`, 'utf8').digest('hex').slice(0, 16);
};

export const readAutoSyncState = (statePath: string): AutoSyncState => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as AutoSyncState;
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
  const tempPath = path.join(dir, `.${AUTO_SYNC_STATE_FILE}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tempPath, statePath);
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

    if (entry.backoffUntil !== undefined && now < entry.backoffUntil) {
      return false;
    }
    if (mode === 'pull' && entry.lastPullAt !== undefined && now - entry.lastPullAt < AUTO_SYNC_PULL_COOLDOWN_MS) {
      return false;
    }
    if (entry.inFlightUntil !== undefined && now < entry.inFlightUntil) {
      if (mode === 'push') {
        updateAutoSyncEntry(ctx.homeDir, syncUrl, config.dbPath, (current) => ({ ...current, dirtyAt: now }));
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
      updateAutoSyncEntry(ctx.homeDir, syncUrl, config.dbPath, (current) => {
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
    if (entry.backoffUntil !== undefined && now < entry.backoffUntil) {
      return;
    }
    if (entry.lastPullAt !== undefined && now - entry.lastPullAt < pullCooldownMs) {
      return;
    }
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
      updateAutoSyncEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => {
        const { backoffUntil: _cleared, ...rest } = current;
        return { ...rest, lastPullAt: nowFn() };
      });
    } catch {
      updateAutoSyncEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({
        ...current,
        backoffUntil: nowFn() + failureBackoffMs,
      }));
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
      if (entry.backoffUntil !== undefined && now < entry.backoffUntil) {
        pendingPush = false;
        return;
      }
      pendingPush = false;
      const startedIso = new Date(now).toISOString();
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
        updateAutoSyncEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => {
          const { backoffUntil: _cleared, ...rest } = current;
          return { ...rest, lastPushAt: nowFn(), lastPushAtIso: startedIso };
        });
      } catch {
        updateAutoSyncEntry(options.homeDir, syncUrl, options.config.dbPath, (current) => ({
          ...current,
          backoffUntil: nowFn() + failureBackoffMs,
        }));
        return;
      }
    }
  };

  const startOperation = (task: () => Promise<void>): void => {
    if (activePromise !== null) {
      return;
    }
    const promise = task().finally(() => {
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
        const spawnFallback = options.spawnDetachedPush ?? (() => {
          spawnDetachedWorker({
            mode: 'push',
            dbPath: options.config.dbPath,
            homeDir: options.homeDir,
            cwd: options.cwd,
          });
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
