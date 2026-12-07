import {
  ConflictError,
  ConnectionError,
  NotFoundError,
  StorageError,
  ValidationError,
} from '../errors.js';

export type SqliteErrorCode = `SQLITE_${string}`;

const isSqliteErrorCode = (value: unknown): value is SqliteErrorCode => {
  return typeof value === 'string' && value.startsWith('SQLITE_');
};

/** Returns the extended result-code name of a better-sqlite3 SqliteError, if any. */
export const sqliteErrorCode = (error: unknown): SqliteErrorCode | undefined => {
  if (!(error instanceof Error) || !('code' in error)) {
    return undefined;
  }
  return isSqliteErrorCode(error.code) ? error.code : undefined;
};

/** 'SQLITE_IOERR_SHORT_READ' -> 'SQLITE_IOERR'. */
export const primarySqliteCode = (code: SqliteErrorCode): SqliteErrorCode => {
  const [, primary] = code.split('_');
  return `SQLITE_${primary ?? ''}`;
};

const FILESYSTEM_ERROR_CODES = new Set(['EACCES', 'ENOTDIR', 'EROFS', 'EPERM', 'EEXIST', 'ENOENT']);

const isFilesystemError = (error: unknown): boolean => {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    FILESYSTEM_ERROR_CODES.has(error.code)
  );
};

const translateByExtendedCode = (
  code: SqliteErrorCode,
  cause: unknown,
): StorageError | undefined => {
  switch (code) {
    case 'SQLITE_CONSTRAINT_PRIMARYKEY':
    case 'SQLITE_CONSTRAINT_UNIQUE':
      return new ConflictError('A record with the same ID already exists.', { cause });
    case 'SQLITE_CONSTRAINT_FOREIGNKEY':
      return new NotFoundError('The referenced thread does not exist.', { cause });
    case 'SQLITE_CONSTRAINT_CHECK':
    case 'SQLITE_CONSTRAINT_NOTNULL':
    case 'SQLITE_CONSTRAINT_DATATYPE':
      return new ValidationError('A stored value failed a database constraint.', { cause });
    case 'SQLITE_CONSTRAINT_TRIGGER':
      return new StorageError('Checkpoints are append-only.', 'STORAGE_ERROR', { cause });
    default:
      return undefined;
  }
};

const translateByPrimaryCode = (code: SqliteErrorCode, cause: unknown): StorageError => {
  switch (primarySqliteCode(code)) {
    case 'SQLITE_CONSTRAINT':
      return new StorageError('A database constraint was violated.', 'STORAGE_ERROR', { cause });
    case 'SQLITE_BUSY':
    case 'SQLITE_LOCKED':
      return new ConnectionError('The WorkLog database is busy. Retry the operation.', { cause });
    case 'SQLITE_CANTOPEN':
      return new ConnectionError('Unable to open the WorkLog database file.', { cause });
    case 'SQLITE_READONLY':
      return new ConnectionError('The WorkLog database is read-only.', { cause });
    case 'SQLITE_NOTADB':
      return new ConnectionError('The configured file is not a valid SQLite database.', { cause });
    case 'SQLITE_CORRUPT':
      return new StorageError('The WorkLog database is corrupted.', 'STORAGE_ERROR', { cause });
    case 'SQLITE_IOERR':
    case 'SQLITE_FULL':
    case 'SQLITE_NOMEM':
      return new StorageError('A storage I/O error occurred.', 'STORAGE_ERROR', { cause });
    default:
      return new StorageError('An unexpected storage error occurred.', 'STORAGE_ERROR', { cause });
  }
};

/** Maps any thrown value to a StorageError subclass; StorageErrors pass through unchanged. */
export const translateSqliteError = (error: unknown): StorageError => {
  if (error instanceof StorageError) {
    return error;
  }

  const code = sqliteErrorCode(error);
  if (code !== undefined) {
    return translateByExtendedCode(code, error) ?? translateByPrimaryCode(code, error);
  }

  if (isFilesystemError(error)) {
    return new ConnectionError('Unable to access the WorkLog data directory.', { cause: error });
  }

  return new StorageError('An unexpected storage error occurred.', 'STORAGE_ERROR', {
    cause: error,
  });
};
