import { performance } from 'node:perf_hooks';
import { ConnectionError, StorageError } from '../errors.js';
import type { SqliteStorageConfig } from '../types.js';
import type { Database, DatabaseConstructor } from './driver.js';
import { primarySqliteCode, sqliteErrorCode, translateSqliteError } from './errors.js';
import { assertWorkLogDatabase, MIGRATIONS, runMigrations, type Migration } from './migrations.js';
import {
  ensureDatabaseDirectory,
  ensurePrivateDatabaseFile,
  MEMORY_DB_PATH,
  resolveBusyTimeout,
  resolveDatabasePath,
  restrictDatabaseFileMode,
} from './paths.js';

const MIN_SQLITE_VERSION: readonly [number, number, number] = [3, 37, 0];
const OPEN_RETRY_SLICE_MS = 10;
const WAIT_BUFFER = new Int32Array(new SharedArrayBuffer(4));

const isBusySqliteError = (error: unknown): boolean => {
  const code = sqliteErrorCode(error);
  if (code === undefined) {
    return false;
  }
  const primary = primarySqliteCode(code);
  return primary === 'SQLITE_BUSY' || primary === 'SQLITE_LOCKED';
};

const sleepUntil = (deadline: number, attempt: number): boolean => {
  const remaining = Math.floor(deadline - performance.now());
  if (remaining <= 0) {
    return false;
  }
  Atomics.wait(WAIT_BUFFER, 0, 0, Math.min(OPEN_RETRY_SLICE_MS * (attempt + 1), remaining));
  return true;
};

const assertSqliteVersion = (db: Database): void => {
  const row: unknown = db.prepare('SELECT sqlite_version() AS version').get();
  const version =
    typeof row === 'object' && row !== null && 'version' in row && typeof row.version === 'string'
      ? row.version
      : '';
  const parts = version.split('.').map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < MIN_SQLITE_VERSION.length; index += 1) {
    const actual = parts[index] ?? 0;
    const required = MIN_SQLITE_VERSION[index] ?? 0;
    if (actual !== required) {
      if (actual > required) {
        return;
      }
      throw new ConnectionError(
        `WorkLog requires SQLite ${MIN_SQLITE_VERSION.join('.')} or newer.`,
      );
    }
  }
};

const configureConnection = (db: Database, isMemory: boolean): void => {
  const expectedMode = isMemory ? 'memory' : 'wal';
  const currentMode = db.pragma('journal_mode', { simple: true });
  const journalMode = currentMode === expectedMode
    ? currentMode
    : db.pragma('journal_mode = WAL', { simple: true });
  if (journalMode !== expectedMode) {
    throw new ConnectionError('WorkLog requires a local filesystem that supports SQLite WAL mode.');
  }

  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('trusted_schema = OFF');
  db.pragma('temp_store = MEMORY');
  db.pragma('journal_size_limit = 67108864');
};

export const openDatabase = (
  Driver: DatabaseConstructor,
  config: SqliteStorageConfig,
  migrations: readonly Migration[] = MIGRATIONS,
): Database => {
  const resolvedPath = resolveDatabasePath(config.dbPath);
  const timeout = resolveBusyTimeout(config.busyTimeoutMs);
  const isMemory = resolvedPath === MEMORY_DB_PATH;
  if (!isMemory) {
    ensureDatabaseDirectory(resolvedPath);
    ensurePrivateDatabaseFile(resolvedPath);
  }

  // Switching a fresh database into WAL can bypass busy_timeout; see src/storage/sqlite/README.md#opening.
  const deadline = performance.now() + timeout;
  for (let attempt = 0; ; attempt += 1) {
    const attemptTimeout = attempt === 0 ? timeout : Math.max(0, Math.floor(deadline - performance.now()));
    let db: Database;
    try {
      db = new Driver(resolvedPath, { timeout: attemptTimeout });
    } catch (error) {
      if (!isMemory && isBusySqliteError(error) && sleepUntil(deadline, attempt)) {
        continue;
      }
      throw translateOpenError(error);
    }

    try {
      assertSqliteVersion(db);
      assertWorkLogDatabase(db);
      configureConnection(db, isMemory);
      runMigrations(db, migrations);
      restrictDatabaseFileMode(resolvedPath);
      if (attempt > 0) {
        db.pragma(`busy_timeout = ${timeout}`);
      }
      return db;
    } catch (error) {
      db.close();
      if (!isMemory && isBusySqliteError(error) && sleepUntil(deadline, attempt)) {
        continue;
      }
      throw translateSqliteError(error);
    }
  }
};

const translateOpenError = (error: unknown): StorageError => {
  const translated = translateSqliteError(error);
  if (translated.code === 'STORAGE_ERROR' && !(error instanceof StorageError)) {
    return new ConnectionError('Unable to open the WorkLog database file.', { cause: error });
  }
  return translated;
};

/** Reads a PRAGMA value; intended for tests and diagnostics. */
export const inspectPragma = (db: Database, name: string): unknown => {
  return db.pragma(name, { simple: true });
};
