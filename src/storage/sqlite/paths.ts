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
  const dir = path.dirname(resolvedPath);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32' && path.basename(dir) === '.worklog') {
      const stat = fs.lstatSync(dir);
      if (stat.isDirectory() && !stat.isSymbolicLink() && (stat.mode & 0o077) !== 0) {
        fs.chmodSync(dir, 0o700);
      }
    }
  } catch (cause) {
    throw new ConnectionError('Unable to create the WorkLog data directory.', { cause });
  }
};

const assertRegularOrMissing = (filePath: string): void => {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new ConnectionError('Unable to open the WorkLog database file.');
    }
  } catch (error) {
    if (error instanceof ConnectionError) {
      throw error;
    }
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code !== 'ENOENT') {
      throw new ConnectionError('Unable to open the WorkLog database file.', { cause: error });
    }
  }
};

/** Rejects symlinked DB/WAL/SHM paths and pre-creates a missing DB file with 0o600. */
export const ensurePrivateDatabaseFile = (resolvedPath: string): void => {
  if (resolvedPath === MEMORY_DB_PATH) {
    return;
  }
  assertRegularOrMissing(resolvedPath);
  assertRegularOrMissing(`${resolvedPath}-wal`);
  assertRegularOrMissing(`${resolvedPath}-shm`);
  if (process.platform === 'win32') {
    return;
  }
  try {
    const fd = fs.openSync(resolvedPath, 'ax', 0o600);
    fs.closeSync(fd);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code !== 'EEXIST') {
      throw new ConnectionError('Unable to open the WorkLog database file.', { cause: error });
    }
  }
};

const restrictSingleFileMode = (filePath: string): void => {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o777) !== 0o600) {
      fs.chmodSync(filePath, 0o600);
    }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code !== 'ENOENT') {
      throw error;
    }
  }
};

export const restrictDatabaseFileMode = (resolvedPath: string): void => {
  if (process.platform === 'win32' || resolvedPath === MEMORY_DB_PATH) {
    return;
  }
  restrictSingleFileMode(resolvedPath);
  restrictSingleFileMode(`${resolvedPath}-wal`);
  restrictSingleFileMode(`${resolvedPath}-shm`);
};
