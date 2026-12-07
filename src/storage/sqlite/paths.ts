import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConnectionError, ValidationError } from '../errors.js';

export const MEMORY_DB_PATH = ':memory:';
export const DEFAULT_BUSY_TIMEOUT_MS = 5000;
export const MAX_BUSY_TIMEOUT_MS = 60000;

export const defaultDatabasePath = (): string => path.join(os.homedir(), '.worklog', 'log.db');

export const resolveDatabasePath = (dbPath: string | undefined): string => {
  if (dbPath === undefined) {
    return defaultDatabasePath();
  }
  if (dbPath === MEMORY_DB_PATH) {
    return dbPath;
  }
  if (typeof dbPath !== 'string' || dbPath.length === 0 || dbPath.includes('\0')) {
    throw new ValidationError('SqliteStorageConfig.dbPath must be a non-empty path.');
  }

  const expanded = dbPath === '~' || dbPath.startsWith('~/') || dbPath.startsWith('~\\')
    ? path.join(os.homedir(), dbPath.slice(1))
    : dbPath;
  return path.resolve(expanded);
};

export const resolveBusyTimeout = (busyTimeoutMs: number | undefined): number => {
  const value = busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
  if (!Number.isInteger(value) || value < 0 || value > MAX_BUSY_TIMEOUT_MS) {
    throw new ValidationError(
      `SqliteStorageConfig.busyTimeoutMs must be an integer from 0 to ${MAX_BUSY_TIMEOUT_MS}.`,
    );
  }
  return value;
};

export const ensureDatabaseDirectory = (resolvedPath: string): void => {
  try {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true, mode: 0o700 });
  } catch (cause) {
    throw new ConnectionError('Unable to create the WorkLog data directory.', { cause });
  }
};

export const restrictDatabaseFileMode = (resolvedPath: string): void => {
  if (process.platform === 'win32' || resolvedPath === MEMORY_DB_PATH) {
    return;
  }
  fs.chmodSync(resolvedPath, 0o600);
};
