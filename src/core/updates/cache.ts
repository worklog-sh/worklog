import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isNewerVersion, isValidSemver } from './semver.js';
import {
  CHECK_INTERVAL_MS,
  CLI_NOTIFY_INTERVAL_MS,
  FAILURE_BACKOFF_MS,
  MCP_NOTIFY_INTERVAL_MS,
  UPDATE_CACHE_FILE_NAME,
  UPDATE_ENV,
  type UpdateCache,
  type UpdateEnvRecord,
} from './types.js';

const CACHE_FILE_MODE = 0o600;
const RENAME_RETRY_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY']);
const RENAME_MAX_ATTEMPTS = 5;
const RENAME_RETRY_DELAY_MS = 15;

const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

/** Blocks synchronously; worst case across all retries is ~150ms. */
const sleepSync = (ms: number): void => {
  Atomics.wait(SLEEP_CELL, 0, 0, ms);
};

const isTransientLockError = (error: unknown): boolean => {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    && RENAME_RETRY_CODES.has(error.code);
};

/** Renames with a small bounded retry for transient Windows EPERM/EBUSY file locks. */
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

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const readTimestamp = (value: unknown): number | null => {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
};

const readVersion = (value: unknown): string | null => {
  return isValidSemver(value) ? value : null;
};

export const emptyUpdateCache = (): UpdateCache => ({
  lastCheckedAt: null,
  lastAttemptAt: null,
  latestVersion: null,
  lastNotifiedAt: null,
  lastNotifiedVersion: null,
  lastMcpNotifiedAt: null,
  lastMcpNotifiedVersion: null,
});

export const resolveUpdateCachePath = (
  env: UpdateEnvRecord = process.env,
  homeDir: string = os.homedir(),
): string => {
  const override = env[UPDATE_ENV.cachePath]?.trim();
  if (override !== undefined && override !== '') {
    return path.resolve(override);
  }
  return path.join(homeDir, '.worklog', UPDATE_CACHE_FILE_NAME);
};

/** Reads the update cache safely, returning an all-null object on missing or corrupt files. */
export const readUpdateCache = (cachePath: string): UpdateCache => {
  try {
    const raw = fs.readFileSync(cachePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return emptyUpdateCache();
    }
    return {
      lastCheckedAt: readTimestamp(parsed.lastCheckedAt),
      lastAttemptAt: readTimestamp(parsed.lastAttemptAt),
      latestVersion: readVersion(parsed.latestVersion),
      lastNotifiedAt: readTimestamp(parsed.lastNotifiedAt),
      lastNotifiedVersion: readVersion(parsed.lastNotifiedVersion),
      lastMcpNotifiedAt: readTimestamp(parsed.lastMcpNotifiedAt),
      lastMcpNotifiedVersion: readVersion(parsed.lastMcpNotifiedVersion),
    };
  } catch {
    return emptyUpdateCache();
  }
};

const writeUpdateCacheAtomic = (cachePath: string, cache: UpdateCache): void => {
  const tempPath = `${cachePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(tempPath, `${JSON.stringify(cache, null, 2)}\n`, {
      encoding: 'utf8',
      mode: CACHE_FILE_MODE,
      flag: 'wx',
    });
    if (process.platform !== 'win32') {
      fs.chmodSync(tempPath, CACHE_FILE_MODE);
    }
    renameWithRetry(tempPath, cachePath);
  } catch {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup errors in read-only or locked directories.
    }
  }
};

/** Re-reads the latest cache from disk before applying a partial patch atomically. */
export const mergeUpdateCache = (
  cachePath: string,
  patchFn: (current: UpdateCache) => Partial<UpdateCache>,
): UpdateCache => {
  const current = readUpdateCache(cachePath);
  const patch = patchFn(current);
  const merged: UpdateCache = {
    lastCheckedAt: patch.lastCheckedAt !== undefined ? readTimestamp(patch.lastCheckedAt) : current.lastCheckedAt,
    lastAttemptAt: patch.lastAttemptAt !== undefined ? readTimestamp(patch.lastAttemptAt) : current.lastAttemptAt,
    latestVersion: patch.latestVersion !== undefined ? readVersion(patch.latestVersion) : current.latestVersion,
    lastNotifiedAt: patch.lastNotifiedAt !== undefined ? readTimestamp(patch.lastNotifiedAt) : current.lastNotifiedAt,
    lastNotifiedVersion: patch.lastNotifiedVersion !== undefined
      ? readVersion(patch.lastNotifiedVersion)
      : current.lastNotifiedVersion,
    lastMcpNotifiedAt: patch.lastMcpNotifiedAt !== undefined
      ? readTimestamp(patch.lastMcpNotifiedAt)
      : current.lastMcpNotifiedAt,
    lastMcpNotifiedVersion: patch.lastMcpNotifiedVersion !== undefined
      ? readVersion(patch.lastMcpNotifiedVersion)
      : current.lastMcpNotifiedVersion,
  };
  writeUpdateCacheAtomic(cachePath, merged);
  return merged;
};

export const shouldRefreshCache = (cache: UpdateCache, now: number): boolean => {
  const isStale = cache.lastCheckedAt === null || now - cache.lastCheckedAt >= CHECK_INTERVAL_MS;
  const pastBackoff = cache.lastAttemptAt === null || now - cache.lastAttemptAt >= FAILURE_BACKOFF_MS;
  return isStale && pastBackoff;
};

export const shouldNotifyCli = (cache: UpdateCache, currentVersion: string, now: number): boolean => {
  if (cache.latestVersion === null || !isNewerVersion(cache.latestVersion, currentVersion)) {
    return false;
  }
  return (
    cache.lastNotifiedVersion !== cache.latestVersion ||
    cache.lastNotifiedAt === null ||
    now - cache.lastNotifiedAt >= CLI_NOTIFY_INTERVAL_MS
  );
};

export const shouldNotifyMcp = (cache: UpdateCache, currentVersion: string, now: number): boolean => {
  if (cache.latestVersion === null || !isNewerVersion(cache.latestVersion, currentVersion)) {
    return false;
  }
  return (
    cache.lastMcpNotifiedVersion !== cache.latestVersion ||
    cache.lastMcpNotifiedAt === null ||
    now - cache.lastMcpNotifiedAt >= MCP_NOTIFY_INTERVAL_MS
  );
};
