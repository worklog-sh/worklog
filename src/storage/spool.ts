import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { StorageAdapter } from './adapter.js';
import { ConflictError, ConnectionError, StorageError, ValidationError } from './errors.js';
import { normalizeProjectKey, projectDisplayName, stripUrlCredentials } from './project-key.js';
import type {
  Checkpoint,
  CheckpointType,
  ProjectRef,
  RecordCheckpointCommand,
  RecordCheckpointTarget,
} from './types.js';
import {
  compareIds,
  isCheckpointSource,
  isCheckpointType,
  isThreadStatus,
} from './validation.js';

export const MAX_SPOOL_FILES = 1000;
export const MAX_SPOOL_FILE_BYTES = 65_536;
export const DEFAULT_REPLAY_LIMIT = 500;
const SPOOL_EXTENSION = '.json';
const LEGACY_PROJECT_KEY = 'legacy-project';

/** A checkpoint a Git hook could not write because the database was locked. Already redacted. */
export type SpoolRecord = {
  readonly version: 2;
  readonly command: RecordCheckpointCommand;
};

/** WL-05 record shape; still replayed so spools written before an upgrade are not lost. */
export type LegacySpoolRecord = {
  readonly version: 1;
  readonly thread?: {
    readonly id: string;
    readonly project: string;
    readonly title: string;
    readonly branch?: string;
    readonly createdAt: string;
  };
  readonly checkpoint: Omit<Checkpoint, 'type'> & { readonly type: CheckpointType | 'finished' };
};

export type AnySpoolRecord = SpoolRecord | LegacySpoolRecord;

export type SpoolReplayResult = {
  applied: number;
  duplicates: number;
  quarantined: number;
  remaining: number;
};

export type SpoolReplayOptions = {
  /** Maximum records applied per replay. Defaults to 500. */
  maxRecords?: number;
  /** Optional text sanitizer (e.g. redactor) applied to spooled text before storage. */
  sanitizeText?: (text: string) => string;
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

const LOCK_RETRY_ATTEMPTS = 5;
const LOCK_RETRY_DELAY_MS = 15;

/** Windows reports files another process is deleting or scanning as EPERM/EBUSY rather than ENOENT; elsewhere EPERM is a real permission error. */
const isTransientLockError = (error: unknown): boolean => {
  const code = errorCode(error);
  return code === 'EBUSY' || (code === 'EPERM' && process.platform === 'win32');
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a file operation, retrying briefly on transient locks; returns false if the file stayed locked. */
const settleFileOperation = async (operation: () => Promise<void>): Promise<boolean> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await operation();
      return true;
    } catch (error) {
      if (isMissingFileError(error)) {
        return true;
      }
      if (!isTransientLockError(error)) {
        throw error;
      }
      if (attempt >= LOCK_RETRY_ATTEMPTS) {
        // Leave the file; the next replay sees it again (an applied record then counts as a duplicate).
        return false;
      }
      await sleep(LOCK_RETRY_DELAY_MS * attempt);
    }
  }
};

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

type CheckpointFields = Omit<Checkpoint, 'threadId' | 'type'>;

const parseCheckpointFields = (value: Record<string, unknown>): CheckpointFields | null => {
  const id = stringField(value, 'id');
  const summary = stringField(value, 'summary');
  const createdAt = stringField(value, 'createdAt');
  const nextStep = stringField(value, 'nextStep');
  const branch = stringField(value, 'branch');
  const { source } = value;
  if (id === undefined || summary === undefined || createdAt === undefined || !isCheckpointSource(source)) {
    return null;
  }
  return {
    id,
    source,
    summary,
    ...(nextStep === undefined ? {} : { nextStep }),
    ...(branch === undefined ? {} : { branch }),
    createdAt,
  };
};

const parseProjectRef = (value: unknown): ProjectRef | null => {
  if (!isObject(value)) {
    return null;
  }
  const key = stringField(value, 'key');
  const displayName = stringField(value, 'displayName');
  const remoteUrl = stringField(value, 'remoteUrl');
  if (key === undefined || displayName === undefined) {
    return null;
  }
  return { key, displayName, ...(remoteUrl === undefined ? {} : { remoteUrl }) };
};

const parseTarget = (value: unknown): RecordCheckpointTarget | null => {
  if (!isObject(value)) {
    return null;
  }
  if (value.kind === 'thread') {
    const threadId = stringField(value, 'threadId');
    return threadId === undefined ? null : { kind: 'thread', threadId };
  }
  if (value.kind !== 'resolve' || !isObject(value.newThread)) {
    return null;
  }
  const project = parseProjectRef(value.project);
  const id = stringField(value.newThread, 'id');
  const title = stringField(value.newThread, 'title');
  if (project === null || id === undefined || title === undefined) {
    return null;
  }
  return {
    kind: 'resolve',
    project,
    newThread: { id, title },
  };
};

const parseCommand = (value: unknown): RecordCheckpointCommand | null => {
  if (!isObject(value) || !isObject(value.checkpoint)) {
    return null;
  }
  const fields = parseCheckpointFields(value.checkpoint);
  const { type } = value.checkpoint;
  const target = parseTarget(value.target);
  const { status } = value;
  if (fields === null || !isCheckpointType(type) || target === null) {
    return null;
  }
  if (status !== undefined && !isThreadStatus(status)) {
    return null;
  }
  return {
    checkpoint: { ...fields, type },
    ...(status === undefined ? {} : { status }),
    target,
  };
};

const parseLegacyRecord = (value: Record<string, unknown>): LegacySpoolRecord | null => {
  if (!isObject(value.checkpoint)) {
    return null;
  }
  const fields = parseCheckpointFields(value.checkpoint);
  const threadId = stringField(value.checkpoint, 'threadId');
  const { type: rawType } = value.checkpoint;
  if (fields === null || threadId === undefined) {
    return null;
  }
  const type: CheckpointType | 'finished' | null =
    rawType === 'finished' ? 'finished' : isCheckpointType(rawType) ? rawType : null;
  if (type === null) {
    return null;
  }
  const checkpoint = { ...fields, threadId, type };
  if (value.thread === undefined) {
    return { version: 1, checkpoint };
  }
  if (!isObject(value.thread)) {
    return null;
  }
  const id = stringField(value.thread, 'id');
  const project = stringField(value.thread, 'project');
  const title = stringField(value.thread, 'title');
  const createdAt = stringField(value.thread, 'createdAt');
  const branch = stringField(value.thread, 'branch');
  if (id === undefined || project === undefined || title === undefined || createdAt === undefined) {
    return null;
  }
  return {
    version: 1,
    thread: { id, project, title, ...(branch === undefined ? {} : { branch }), createdAt },
    checkpoint,
  };
};

/** Shape checks only; the adapter validates values and failures are quarantined. */
export const parseSpoolRecord = (value: unknown): AnySpoolRecord | null => {
  if (!isObject(value)) {
    return null;
  }
  if (value.version === 1) {
    return parseLegacyRecord(value);
  }
  if (value.version !== 2) {
    return null;
  }
  const command = parseCommand(value.command);
  return command === null ? null : { version: 2, command };
};

const checkpointOf = (record: AnySpoolRecord): { id: string; createdAt: string } => {
  return record.version === 2 ? record.command.checkpoint : record.checkpoint;
};

const legacyProjectKey = (project: string): string => {
  try {
    return normalizeProjectKey(project);
  } catch (error) {
    if (error instanceof ValidationError) {
      return LEGACY_PROJECT_KEY;
    }
    throw error;
  }
};

const applyLegacyRecord = async (
  storage: StorageAdapter,
  record: LegacySpoolRecord,
  sanitizeText?: (text: string) => string,
): Promise<void> => {
  const { thread, checkpoint } = record;
  if (thread !== undefined) {
    const key = legacyProjectKey(thread.project);
    const rawDisplay = projectDisplayName(thread.project, key);
    const displayName = sanitizeText === undefined ? rawDisplay : (sanitizeText(rawDisplay).trim() || key);
    const project = await storage.ensureProject(
      { key, displayName },
      thread.createdAt,
    );
    try {
      await storage.createThread({
        id: thread.id,
        projectId: project.id,
        title: thread.title,
        createdAt: thread.createdAt,
      });
    } catch (error) {
      if (!(error instanceof ConflictError)) {
        throw error;
      }
    }
  }
  const { threadId, type, ...fields } = checkpoint;
  const branch = fields.branch ?? thread?.branch;
  await storage.recordCheckpoint({
    checkpoint: {
      ...fields,
      ...(branch === undefined ? {} : { branch }),
      type: type === 'finished' ? 'completed' : type,
    },
    target: { kind: 'thread', threadId },
  });
};

const GIT_SCP_PREFIX_RE = /^(git@)([^\s:/\\]+:.*)$/i;

const sanitizeSpooledRemoteUrl = (
  rawUrl: string,
  sanitizeText: (text: string) => string,
): string => {
  const stripped = stripUrlCredentials(rawUrl);
  const gitScp = GIT_SCP_PREFIX_RE.exec(stripped);
  if (gitScp?.[1] !== undefined && gitScp[2] !== undefined) {
    return `${gitScp[1]}${sanitizeText(gitScp[2])}`;
  }
  return sanitizeText(stripped);
};

const sanitizeRecord = (
  record: AnySpoolRecord,
  sanitizeText?: (text: string) => string,
): AnySpoolRecord => {
  if (sanitizeText === undefined) {
    return record;
  }
  if (record.version === 1) {
    return {
      ...record,
      ...(record.thread === undefined ? {} : {
        thread: {
          ...record.thread,
          title: sanitizeText(record.thread.title),
          ...(record.thread.branch === undefined ? {} : { branch: sanitizeText(record.thread.branch) }),
        },
      }),
      checkpoint: {
        ...record.checkpoint,
        summary: sanitizeText(record.checkpoint.summary),
        ...(record.checkpoint.nextStep === undefined ? {} : { nextStep: sanitizeText(record.checkpoint.nextStep) }),
        ...(record.checkpoint.branch === undefined ? {} : { branch: sanitizeText(record.checkpoint.branch) }),
      },
    };
  }
  const { command } = record;
  return {
    version: 2,
    command: {
      ...command,
      checkpoint: {
        ...command.checkpoint,
        summary: sanitizeText(command.checkpoint.summary),
        ...(command.checkpoint.nextStep === undefined ? {} : { nextStep: sanitizeText(command.checkpoint.nextStep) }),
        ...(command.checkpoint.branch === undefined ? {} : { branch: sanitizeText(command.checkpoint.branch) }),
      },
      target: command.target.kind === 'resolve'
        ? {
            ...command.target,
            project: {
              ...command.target.project,
              displayName: sanitizeText(command.target.project.displayName),
              ...(command.target.project.remoteUrl === undefined
                ? {}
                : { remoteUrl: sanitizeSpooledRemoteUrl(command.target.project.remoteUrl, sanitizeText) }),
            },
            newThread: {
              ...command.target.newThread,
              title: sanitizeText(command.target.newThread.title),
            },
          }
        : command.target,
    },
  };
};

const applyRecord = async (
  storage: StorageAdapter,
  record: AnySpoolRecord,
  sanitizeText?: (text: string) => string,
): Promise<void> => {
  const safeRecord = sanitizeRecord(record, sanitizeText);
  if (safeRecord.version === 1) {
    await applyLegacyRecord(storage, safeRecord, sanitizeText);
    return;
  }
  await storage.recordCheckpoint(safeRecord.command);
};

type SpoolEntry = { readonly file: string; readonly record: AnySpoolRecord };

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

  const remove = (file: string): Promise<boolean> =>
    settleFileOperation(() => fs.unlink(path.join(directory, file)));

  const quarantine = async (file: string): Promise<boolean> => {
    await fs.mkdir(failedDirectory, { recursive: true, mode: 0o700 });
    return settleFileOperation(() => fs.rename(path.join(directory, file), path.join(failedDirectory, file)));
  };

  const readEntries = async (
    files: readonly string[],
  ): Promise<{ entries: SpoolEntry[]; invalid: string[] }> => {
    const entries: SpoolEntry[] = [];
    const invalid: string[] = [];
    for (const file of files) {
      const filePath = path.join(directory, file);
      let content: string;
      try {
        const stat = await fs.lstat(filePath);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_SPOOL_FILE_BYTES) {
          invalid.push(file);
          continue;
        }
        content = await fs.readFile(filePath, 'utf8');
      } catch (error) {
        // Another replaying process is removing it, or it is briefly locked; a later replay picks it up.
        if (isMissingFileError(error) || isTransientLockError(error)) {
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
    entries.sort((left, right) => {
      const a = checkpointOf(left.record);
      const b = checkpointOf(right.record);
      return compareIds(a.createdAt, b.createdAt) || compareIds(a.id, b.id);
    });
    return { entries, invalid };
  };

  return {
    directory,

    async enqueue(record) {
      try {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        if ((await listFiles()).length >= MAX_SPOOL_FILES) {
          throw new StorageError('The WorkLog spool is full.');
        }
        const target = path.join(directory, fileNameFor(record.command.checkpoint.id));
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
          if (await quarantine(file)) {
            result.quarantined += 1;
          }
        }

        for (const { file, record } of entries.slice(0, maxRecords)) {
          try {
            await applyRecord(storage, record, options.sanitizeText);
          } catch (error) {
            if (error instanceof ConnectionError) {
              break;
            }
            if (error instanceof ConflictError) {
              if (await remove(file)) {
                result.duplicates += 1;
              }
            } else if (await quarantine(file)) {
              result.quarantined += 1;
            }
            continue;
          }
          // Outside the apply try: a failed cleanup must never quarantine an already-applied record.
          await remove(file);
          result.applied += 1;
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
