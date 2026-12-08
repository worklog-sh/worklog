import type { StorageAdapter } from '../adapter.js';
import { ConflictError, ConnectionError, NotFoundError, StorageError } from '../errors.js';
import type {
  Checkpoint,
  CheckpointFilter,
  SqliteStorageConfig,
  Thread,
  ThreadFilter,
} from '../types.js';
import {
  isThreadStatus,
  nextThreadStatus,
  timestampValue,
  validateCheckpoint,
  validatePagination,
  validateThread,
} from '../validation.js';
import { openDatabase } from './connection.js';
import { loadDriver, type Database, type Statement } from './driver.js';
import { translateSqliteError } from './errors.js';
import {
  ARCHIVE_THREADS_SQL,
  buildCheckpointQuery,
  buildThreadQuery,
  CHECKPOINT_EXISTS_SQL,
  INSERT_CHECKPOINT_SQL,
  INSERT_THREAD_SQL,
  SELECT_CHECKPOINT_SQL,
  SELECT_THREAD_SQL,
  SELECT_THREAD_STATE_SQL,
  UPDATE_THREAD_STATE_SQL,
  UPSERT_THREAD_SQL,
} from './queries.js';
import { checkpointFromRow, threadFromRow } from './rows.js';

const copyCheckpoint = (checkpoint: Checkpoint): Checkpoint => ({
  id: checkpoint.id,
  threadId: checkpoint.threadId,
  source: checkpoint.source,
  type: checkpoint.type,
  summary: checkpoint.summary,
  ...(checkpoint.nextStep === undefined ? {} : { nextStep: checkpoint.nextStep }),
  createdAt: checkpoint.createdAt,
});

const threadState = (row: unknown): { status: Thread['status']; updatedAt: string } => {
  if (
    typeof row !== 'object' ||
    row === null ||
    !('status' in row) ||
    !('updated_at' in row) ||
    !isThreadStatus(row.status) ||
    typeof row.updated_at !== 'string'
  ) {
    throw new StorageError('Stored thread row is malformed.');
  }
  return { status: row.status, updatedAt: row.updated_at };
};

export class SqliteStorageAdapter implements StorageAdapter {
  readonly kind = 'sqlite';

  private readonly config: SqliteStorageConfig;

  private db: Database | null = null;

  private opening: Promise<void> | null = null;

  private readonly statements = new Map<string, Statement>();

  constructor(config: SqliteStorageConfig = { type: 'sqlite' }) {
    this.config = { ...config };
  }

  async init(): Promise<void> {
    if (this.db !== null) {
      return;
    }
    if (this.opening === null) {
      this.opening = this.open().finally(() => {
        this.opening = null;
      });
    }
    await this.opening;
  }

  async close(): Promise<void> {
    await this.opening?.catch(() => undefined);
    const { db } = this;
    if (db === null) {
      return;
    }
    this.db = null;
    this.statements.clear();
    try {
      // Best effort: never wait for, or fail on, another process's write lock while closing.
      db.pragma('busy_timeout = 0');
      db.exec('PRAGMA optimize');
    } catch {
      // Skipping optimization is harmless; the next close retries it.
    } finally {
      db.close();
    }
  }

  async upsertThread(thread: Thread): Promise<Thread> {
    return this.run(() => {
      validateThread(thread);
      const row: unknown = this.statement(UPSERT_THREAD_SQL).get(
        thread.id,
        thread.project,
        thread.title,
        thread.status,
        thread.branch ?? null,
        thread.createdAt,
        thread.updatedAt,
      );
      return threadFromRow(row);
    });
  }

  async createThread(thread: Thread): Promise<Thread> {
    return this.run(() => {
      validateThread(thread);
      const row: unknown = this.statement(INSERT_THREAD_SQL).get(
        thread.id,
        thread.project,
        thread.title,
        thread.status,
        thread.branch ?? null,
        thread.createdAt,
        thread.updatedAt,
      );
      return threadFromRow(row);
    });
  }

  async getThreadById(id: string): Promise<Thread | null> {
    return this.run(() => {
      const row: unknown = this.statement(SELECT_THREAD_SQL).get(id);
      return row === undefined ? null : threadFromRow(row);
    });
  }

  async listThreads(filter: ThreadFilter = {}): Promise<Thread[]> {
    return this.run(() => {
      const query = buildThreadQuery(filter);
      if (query === null) {
        return [];
      }
      return this.statement(query.sql).all(...query.params).map(threadFromRow);
    });
  }

  async archiveFinishedThreads(before: string): Promise<number> {
    return this.run(() => {
      timestampValue(before, 'archive cutoff');
      return this.statement(ARCHIVE_THREADS_SQL).run(before).changes;
    });
  }

  async appendCheckpoint(checkpoint: Checkpoint): Promise<Checkpoint> {
    return this.run((db) => {
      validateCheckpoint(checkpoint);
      const append = db.transaction(() => {
        if (this.statement(CHECKPOINT_EXISTS_SQL).get(checkpoint.id) !== undefined) {
          throw new ConflictError('A checkpoint with the same ID already exists.');
        }

        const row: unknown = this.statement(SELECT_THREAD_STATE_SQL).get(checkpoint.threadId);
        if (row === undefined) {
          throw new NotFoundError('The referenced thread does not exist.');
        }
        const thread = threadState(row);

        this.statement(INSERT_CHECKPOINT_SQL).run(
          checkpoint.id,
          checkpoint.threadId,
          checkpoint.source,
          checkpoint.type,
          checkpoint.summary,
          checkpoint.nextStep ?? null,
          checkpoint.createdAt,
        );

        // Canonical ISO timestamps compare chronologically as strings.
        if (checkpoint.createdAt >= thread.updatedAt) {
          this.statement(UPDATE_THREAD_STATE_SQL).run(
            nextThreadStatus(thread.status, checkpoint.type),
            checkpoint.createdAt,
            checkpoint.threadId,
          );
        }
      });
      append.immediate();
      return copyCheckpoint(checkpoint);
    });
  }

  async getCheckpointById(id: string): Promise<Checkpoint | null> {
    return this.run(() => {
      const row: unknown = this.statement(SELECT_CHECKPOINT_SQL).get(id);
      return row === undefined ? null : checkpointFromRow(row);
    });
  }

  async listCheckpoints(filter: CheckpointFilter = {}): Promise<Checkpoint[]> {
    return this.run(() => {
      const pagination = validatePagination(filter);
      const since = filter.since === undefined
        ? undefined
        : timestampValue(filter.since, 'CheckpointFilter.since');
      const until = filter.until === undefined
        ? undefined
        : timestampValue(filter.until, 'CheckpointFilter.until');
      if (since !== undefined && until !== undefined && since > until) {
        return [];
      }

      const query = buildCheckpointQuery(filter, pagination);
      if (query === null) {
        return [];
      }
      return this.statement(query.sql).all(...query.params).map(checkpointFromRow);
    });
  }

  private async open(): Promise<void> {
    const Driver = await loadDriver();
    this.db = openDatabase(Driver, this.config);
  }

  private requireDb(): Database {
    if (this.db === null) {
      throw new ConnectionError('Storage adapter is not initialized.');
    }
    return this.db;
  }

  /** Runs synchronous database work and translates driver errors; never awaits mid-transaction. */
  private run<T>(work: (db: Database) => T): T {
    const db = this.requireDb();
    try {
      return work(db);
    } catch (error) {
      throw translateSqliteError(error);
    }
  }

  private statement(sql: string): Statement {
    const db = this.requireDb();
    let statement = this.statements.get(sql);
    if (statement === undefined) {
      statement = db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }
}
