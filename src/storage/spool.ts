import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { StorageAdapter } from './adapter.js';
import { ConflictError, ConnectionError, StorageError } from './errors.js';
import type { Checkpoint, Thread } from './types.js';
import {
  compareIds,
  isCheckpointSource,
  isCheckpointType,
  isThreadStatus,
} from './validation.js';

export const MAX_SPOOL_FILES = 1000;
export const DEFAULT_REPLAY_LIMIT = 500;
const SPOOL_EXTENSION = '.json';

/** A checkpoint a Git hook could not write because the database was locked. Already redacted. */
export type SpoolRecord = {
  readonly version: 1;
  /** Thread to create if it does not exist yet; never overwrites an existing thread. */
  readonly thread?: Thread;
  readonly checkpoint: Checkpoint;
};

export type SpoolReplayResult = {
  applied: number;
  duplicates: number;
  quarantined: number;
  remaining: number;
};

export type SpoolReplayOptions = {
  /** Maximum records applied per replay. Defaults to 500. */
  maxRecords?: number;
};

export type CheckpointSpool = {
  readonly directory: string;
  /** Writes one record atomically; throws StorageError when the spool is full or unwritable. */
  enqueue(record: SpoolRecord): Promise<void>;
  /** Applies spooled records through the adapter, oldest first. */
  replay(storage: StorageAdapter, options?: SpoolReplayOptions): Promise<SpoolReplayResult>;
};

/** Returns the spool directory next to a resolved database path, or null for in-memory databases. */
export const spoolDirectoryFor = (resolvedDbPath: string): string | null => {
  return resolvedDbPath === ':memory:' ? null : path.join(path.dirname(resolvedDbPath), 'spool');
};

const errorCode = (error: unknown): unknown => {
  return error instanceof Error && 'code' in error ? error.code : undefined;
};

const isMissingFileError = (error: unknown): boolean => errorCode(error) === 'ENOENT';

const fileNameFor = (checkpointId: string): string => {
  return `${createHash('sha256').update(checkpointId).digest('hex')}${SPOOL_EXTENSION}`;
};

const isObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const stringField = (value: Record<string, unknown>, key: string): string | undefined => {
  const field = value[key];
  return typeof field === 'string' ? field : undefined;
};

const parseCheckpoint = (value: unknown): Checkpoint | null => {
  if (!isObject(value)) {
    return null;
  }
  const id = stringField(value, 'id');
  const threadId = stringField(value, 'threadId');
  const summary = stringField(value, 'summary');
  const createdAt = stringField(value, 'createdAt');
  const nextStep = stringField(value, 'nextStep');
  const { source, type } = value;
  if (
    id === undefined ||
    threadId === undefined ||
    summary === undefined ||
    createdAt === undefined ||
    !isCheckpointSource(source) ||
    !isCheckpointType(type)
  ) {
    return null;
  }
  return {
    id,
    threadId,
    source,
    type,
    summary,
    ...(nextStep === undefined ? {} : { nextStep }),
    createdAt,
  };
};

const parseThread = (value: unknown): Thread | null => {
  if (!isObject(value)) {
    return null;
  }
  const id = stringField(value, 'id');
  const project = stringField(value, 'project');
  const title = stringField(value, 'title');
  const createdAt = stringField(value, 'createdAt');
  const updatedAt = stringField(value, 'updatedAt');
  const branch = stringField(value, 'branch');
  const { status } = value;
  if (
    id === undefined ||
    project === undefined ||
    title === undefined ||
    createdAt === undefined ||
    updatedAt === undefined ||
    !isThreadStatus(status)
  ) {
    return null;
  }
  return {
    id,
    project,
    title,
    status,
    ...(branch === undefined ? {} : { branch }),
    createdAt,
    updatedAt,
  };
};

export const parseSpoolRecord = (value: unknown): SpoolRecord | null => {
  if (!isObject(value) || value.version !== 1) {
    return null;
  }
  const checkpoint = parseCheckpoint(value.checkpoint);
  if (checkpoint === null) {
    return null;
  }
  if (value.thread === undefined) {
    return { version: 1, checkpoint };
  }
  const thread = parseThread(value.thread);
  return thread === null ? null : { version: 1, thread, checkpoint };
};

type SpoolEntry = { readonly file: string; readonly record: SpoolRecord };

export const createCheckpointSpool = (directory: string): CheckpointSpool => {
  const failedDirectory = path.join(directory, 'failed');

  const listFiles = async (): Promise<string[]> => {
    try {
      const names = await fs.readdir(directory);
      return names.filter((name) => name.endsWith(SPOOL_EXTENSION));
    } catch (error) {
      if (isMissingFileError(error)) {
        return [];
      }
      throw new StorageError('Unable to read the WorkLog spool.', 'STORAGE_ERROR', {
        cause: error,
      });
    }
  };

  const remove = async (file: string): Promise<void> => {
    try {
      await fs.unlink(path.join(directory, file));
    } catch (error) {
      if (!isMissingFileError(error)) {
        throw error;
      }
    }
  };

  const quarantine = async (file: string): Promise<void> => {
    await fs.mkdir(failedDirectory, { recursive: true, mode: 0o700 });
    try {
      await fs.rename(path.join(directory, file), path.join(failedDirectory, file));
    } catch (error) {
      if (!isMissingFileError(error)) {
        throw error;
      }
    }
  };

  const readEntries = async (
    files: readonly string[],
  ): Promise<{ entries: SpoolEntry[]; invalid: string[] }> => {
    const entries: SpoolEntry[] = [];
    const invalid: string[] = [];
    for (const file of files) {
      let content: string;
      try {
        content = await fs.readFile(path.join(directory, file), 'utf8');
      } catch (error) {
        if (isMissingFileError(error)) {
          continue;
        }
        throw error;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        invalid.push(file);
        continue;
      }
      const record = parseSpoolRecord(parsed);
      if (record === null) {
        invalid.push(file);
      } else {
        entries.push({ file, record });
      }
    }
    entries.sort(
      (left, right) =>
        compareIds(left.record.checkpoint.createdAt, right.record.checkpoint.createdAt) ||
        compareIds(left.record.checkpoint.id, right.record.checkpoint.id),
    );
    return { entries, invalid };
  };

  const applyRecord = async (storage: StorageAdapter, record: SpoolRecord): Promise<void> => {
    if (record.thread !== undefined) {
      try {
        await storage.createThread(record.thread);
      } catch (error) {
        if (!(error instanceof ConflictError)) {
          throw error;
        }
      }
    }
    await storage.appendCheckpoint(record.checkpoint);
  };

  return {
    directory,

    async enqueue(record) {
      try {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        if ((await listFiles()).length >= MAX_SPOOL_FILES) {
          throw new StorageError('The WorkLog spool is full.');
        }
        const target = path.join(directory, fileNameFor(record.checkpoint.id));
        const temporary = `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
        await fs.writeFile(temporary, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
        await fs.rename(temporary, target);
      } catch (error) {
        if (error instanceof StorageError) {
          throw error;
        }
        throw new StorageError('Unable to write to the WorkLog spool.', 'STORAGE_ERROR', {
          cause: error,
        });
      }
    },

    async replay(storage, options = {}) {
      const maxRecords = options.maxRecords ?? DEFAULT_REPLAY_LIMIT;
      const result: SpoolReplayResult = { applied: 0, duplicates: 0, quarantined: 0, remaining: 0 };

      try {
        const { entries, invalid } = await readEntries(await listFiles());
        for (const file of invalid) {
          await quarantine(file);
          result.quarantined += 1;
        }

        for (const { file, record } of entries.slice(0, maxRecords)) {
          try {
            await applyRecord(storage, record);
            await remove(file);
            result.applied += 1;
          } catch (error) {
            if (error instanceof ConnectionError) {
              break;
            }
            if (error instanceof ConflictError) {
              await remove(file);
              result.duplicates += 1;
            } else {
              await quarantine(file);
              result.quarantined += 1;
            }
          }
        }

        result.remaining = (await listFiles()).length;
        return result;
      } catch (error) {
        if (error instanceof StorageError) {
          throw error;
        }
        throw new StorageError('Unable to replay the WorkLog spool.', 'STORAGE_ERROR', {
          cause: error,
        });
      }
    },
  };
};
