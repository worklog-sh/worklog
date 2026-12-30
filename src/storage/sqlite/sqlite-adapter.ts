import type { StorageAdapter } from '../adapter.js';
import {
  ConflictError,
  ConnectionError,
  InvalidTransitionError,
  NotFoundError,
  ValidationError,
} from '../errors.js';
import {
  applyCheckpoint,
  assertNotArchived,
  foldThreadCheckpoints,
  initialThread,
  isOpenThread,
} from '../lifecycle.js';
import type {
  Checkpoint,
  CheckpointFilter,
  NewThread,
  Project,
  ProjectAlias,
  ProjectRef,
  RecordCheckpointCommand,
  RecordCheckpointResult,
  SqliteStorageConfig,
  SyncCursorState,
  SyncPullApplyInput,
  SyncPullApplyResult,
  Thread,
  ThreadFilter,
} from '../types.js';
import {
  timestampValue,
  validateNewThread,
  validatePagination,
  validateProjectKey,
  validateProjectRef,
  validateRecordCommand,
  validateThreadFilter,
} from '../validation.js';
import { openDatabase } from './connection.js';
import { loadDriver, type Database, type Statement } from './driver.js';
import { translateSqliteError } from './errors.js';
import {
  ARCHIVE_THREADS_SQL,
  buildCheckpointQuery,
  buildThreadQuery,
  CHECKPOINT_EXISTS_SQL,
  CLEAR_PROJECT_ACTIVE_THREAD_IF_MATCH_SQL,
  INSERT_ALIAS_SQL,
  INSERT_CHECKPOINT_OR_IGNORE_SQL,
  INSERT_CHECKPOINT_SQL,
  INSERT_PROJECT_SQL,
  INSERT_THREAD_SQL,
  LIST_ALIASES_SQL,
  LIST_PROJECTS_SQL,
  LIST_THREAD_CHECKPOINTS_ASC_SQL,
  LIST_UNSYNCED_CHECKPOINTS_SQL,
  MARK_CHECKPOINT_SYNCED_SQL,
  PROJECT_EXISTS_SQL,
  SELECT_ACTIVE_THREAD_SQL,
  SELECT_ALIAS_SQL,
  SELECT_CHECKPOINT_SQL,
  SELECT_NEWER_THREAD_SQL,
  SELECT_PROJECT_BY_KEY_SQL,
  SELECT_SYNC_STATE_SQL,
  SELECT_THREAD_SQL,
  UPDATE_PROJECT_ACTIVE_THREAD_SQL,
  UPDATE_PROJECT_REMOTE_SQL,
  UPDATE_THREAD_SQL,
  UPSERT_SYNC_STATE_SQL,
} from './queries.js';
import {
  checkpointFromRow,
  projectFromRow,
  threadFromRow,
  threadParams,
  threadUpdateParams,
} from './rows.js';

const MAX_CACHED_STATEMENTS = 64;

const aliasTarget = (row: unknown): string | undefined => {
  return typeof row === 'object' && row !== null && 'project_id' in row && typeof row.project_id === 'string'
    ? row.project_id
    : undefined;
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
      // Best effort: never wait for or fail on another process's lock while closing.
      db.pragma('busy_timeout = 0');
      db.exec('PRAGMA optimize');
    } catch {
    } finally {
      db.close();
    }
  }

  async ensureProject(ref: ProjectRef, createdAt: string): Promise<Project> {
    return this.run((db) => {
      validateProjectRef(ref);
      timestampValue(createdAt, 'Project.createdAt');
      const ensure = db.transaction(() => this.ensureProjectRow(ref, createdAt));
      return ensure.immediate();
    });
  }

  async findProject(key: string): Promise<Project | null> {
    return this.run(() => {
      const row: unknown = this.statement(SELECT_PROJECT_BY_KEY_SQL).get(key, key);
      return row === undefined ? null : projectFromRow(row);
    });
  }

  async listProjects(): Promise<Project[]> {
    return this.run(() => this.statement(LIST_PROJECTS_SQL).all().map(projectFromRow));
  }

  async listProjectAliases(): Promise<ProjectAlias[]> {
    return this.run(() =>
      this.statement(LIST_ALIASES_SQL).all().map((row: unknown) => {
        if (
          typeof row !== 'object' || row === null ||
          !('alias' in row) || typeof row.alias !== 'string' ||
          !('project_id' in row) || typeof row.project_id !== 'string' ||
          !('created_at' in row) || typeof row.created_at !== 'string'
        ) {
          throw new ValidationError('Stored project alias row is malformed.');
        }
        return { alias: row.alias, projectId: row.project_id, createdAt: row.created_at };
      }),
    );
  }

  async addProjectAlias(alias: string, projectId: string, createdAt: string): Promise<void> {
    this.run((db) => {
      validateProjectKey(alias, 'alias');
      timestampValue(createdAt, 'alias createdAt');
      const add = db.transaction(() => {
        if (this.statement(PROJECT_EXISTS_SQL).get(projectId) === undefined) {
          throw new NotFoundError('The referenced project does not exist.');
        }
        const existing = aliasTarget(this.statement(SELECT_ALIAS_SQL).get(alias));
        if (existing === projectId) {
          return;
        }
        if (existing !== undefined || this.statement(PROJECT_EXISTS_SQL).get(alias) !== undefined) {
          throw new ConflictError('The alias is already used by another project.');
        }
        this.statement(INSERT_ALIAS_SQL).run(alias, projectId, createdAt);
      });
      add.immediate();
    });
  }

  async createThread(thread: NewThread): Promise<Thread> {
    return this.run((db) => {
      validateNewThread(thread);
      const create = db.transaction((): Thread => {
        if (this.statement(SELECT_THREAD_SQL).get(thread.id) !== undefined) {
          throw new ConflictError('A thread with the same ID already exists.');
        }
        if (this.statement(PROJECT_EXISTS_SQL).get(thread.projectId) === undefined) {
          throw new NotFoundError('The referenced project does not exist.');
        }
        const created = initialThread(thread);
        this.statement(INSERT_THREAD_SQL).run(...threadParams(created));
        if (thread.activate === true) {
          this.statement(UPDATE_PROJECT_ACTIVE_THREAD_SQL).run(created.id, created.projectId);
        }
        return created;
      });
      return create.immediate();
    });
  }

  async updateThreadDetails(
    id: string,
    patch: { title?: string },
  ): Promise<Thread> {
    return this.run((db) => {
      const update = db.transaction((): Thread => {
        const current = this.readThread(id);
        if (current === null) {
          throw new NotFoundError('The referenced thread does not exist.');
        }
        assertNotArchived(current);
        const updated: Thread = {
          ...current,
          title: patch.title ?? current.title,
        };
        validateNewThread(updated);
        this.statement(UPDATE_THREAD_SQL).run(...threadUpdateParams(updated));
        return updated;
      });
      return update.immediate();
    });
  }

  async getActiveThread(projectId: string): Promise<Thread | null> {
    return this.run(() => {
      const row: unknown = this.statement(SELECT_ACTIVE_THREAD_SQL).get(projectId, projectId);
      return row === undefined ? null : threadFromRow(row);
    });
  }

  async setActiveThread(projectId: string, threadId: string | null): Promise<void> {
    this.run((db) => {
      const set = db.transaction(() => {
        const projectRow: unknown = this.statement(SELECT_PROJECT_BY_KEY_SQL).get(projectId, projectId);
        if (projectRow === undefined) {
          throw new NotFoundError('The referenced project does not exist.');
        }
        const project = projectFromRow(projectRow);
        if (threadId === null) {
          this.statement(UPDATE_PROJECT_ACTIVE_THREAD_SQL).run(null, project.id);
          return;
        }
        const thread = this.readThread(threadId);
        if (thread === null) {
          throw new NotFoundError('The referenced thread does not exist.');
        }
        if (thread.projectId !== project.id) {
          throw new ValidationError('The thread belongs to a different project.');
        }
        if (!isOpenThread(thread)) {
          throw new InvalidTransitionError('Only open threads can be set as active.');
        }
        this.statement(UPDATE_PROJECT_ACTIVE_THREAD_SQL).run(thread.id, project.id);
      });
      set.immediate();
    });
  }

  async getThreadById(id: string): Promise<Thread | null> {
    return this.run(() => this.readThread(id));
  }

  async listThreads(filter: ThreadFilter = {}): Promise<Thread[]> {
    return this.run(() => {
      const pagination = validatePagination(filter);
      validateThreadFilter(filter);
      const query = buildThreadQuery(filter, pagination);
      if (query === null) {
        return [];
      }
      return this.statement(query.sql).all(...query.params).map(threadFromRow);
    });
  }

  async archiveCompletedThreads(completedBefore: string, archivedAt: string): Promise<number> {
    return this.run(() => {
      timestampValue(completedBefore, 'archive cutoff');
      timestampValue(archivedAt, 'archivedAt');
      return this.statement(ARCHIVE_THREADS_SQL).run(archivedAt, completedBefore).changes;
    });
  }

  async recordCheckpoint(command: RecordCheckpointCommand): Promise<RecordCheckpointResult> {
    return this.run((db) => {
      validateRecordCommand(command);
      const record = db.transaction((): RecordCheckpointResult => {
        if (this.statement(CHECKPOINT_EXISTS_SQL).get(command.checkpoint.id) !== undefined) {
          throw new ConflictError('A checkpoint with the same ID already exists.');
        }

        const { current, threadCreated } = this.resolveTargetThread(command);
        const checkpoint: Checkpoint = { ...command.checkpoint, threadId: current.id };
        const { thread, reopened } = applyCheckpoint(current, checkpoint, command.status);

        // The thread row must exist before its checkpoint (foreign key).
        if (threadCreated) {
          this.statement(INSERT_THREAD_SQL).run(...threadParams(thread));
          if (thread.status !== 'completed') {
            this.statement(UPDATE_PROJECT_ACTIVE_THREAD_SQL).run(thread.id, thread.projectId);
          }
        }
        this.statement(INSERT_CHECKPOINT_SQL).run(
          checkpoint.id,
          checkpoint.threadId,
          checkpoint.source,
          checkpoint.type,
          checkpoint.summary,
          checkpoint.nextStep ?? null,
          checkpoint.branch ?? null,
          checkpoint.createdAt,
        );
        if (!threadCreated && thread !== current) {
          this.statement(UPDATE_THREAD_SQL).run(...threadUpdateParams(thread));
        }
        let activeThreadCleared = false;
        if (thread.status === 'completed') {
          activeThreadCleared =
            this.statement(CLEAR_PROJECT_ACTIVE_THREAD_IF_MATCH_SQL).run(thread.projectId, thread.id).changes > 0;
        }
        return { thread, checkpoint: copyCheckpoint(checkpoint), threadCreated, reopened, activeThreadCleared };
      });
      return record.immediate();
    });
  }

  /** Must run inside a write transaction. */
  private resolveTargetThread(command: RecordCheckpointCommand): { current: Thread; threadCreated: boolean } {
    const { target } = command;
    if (target.kind === 'thread') {
      const existing = this.readThread(target.threadId);
      if (existing === null) {
        throw new NotFoundError('The referenced thread does not exist.');
      }
      return { current: existing, threadCreated: false };
    }
    const project = this.ensureProjectRow(target.project, command.checkpoint.createdAt);
    const active = project.activeThreadId === null ? null : this.readThread(project.activeThreadId);
    if (active !== null && isOpenThread(active)) {
      return { current: active, threadCreated: false };
    }
    const newerRow: unknown = this.statement(SELECT_NEWER_THREAD_SQL).get(project.id, command.checkpoint.createdAt);
    if (newerRow !== undefined) {
      return { current: threadFromRow(newerRow), threadCreated: false };
    }
    if (this.statement(SELECT_THREAD_SQL).get(target.newThread.id) !== undefined) {
      throw new ConflictError('A thread with the same ID already exists.');
    }
    return {
      current: initialThread({
        id: target.newThread.id,
        projectId: project.id,
        title: target.newThread.title,
        createdAt: command.checkpoint.createdAt,
      }),
      threadCreated: true,
    };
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

  async getSyncCursor(serverUrl: string): Promise<SyncCursorState> {
    return this.run(() => {
      const row: unknown = this.statement(SELECT_SYNC_STATE_SQL).get(serverUrl);
      if (row === undefined) {
        return { lastPullCursor: 0 };
      }
      if (
        typeof row !== 'object' || row === null ||
        !('last_pull_cursor' in row) || typeof row.last_pull_cursor !== 'number'
      ) {
        throw new ValidationError('Stored sync state row is malformed.');
      }
      const lastSyncedAt =
        'last_synced_at' in row && typeof row.last_synced_at === 'string' ? row.last_synced_at : undefined;
      return {
        lastPullCursor: row.last_pull_cursor,
        ...(lastSyncedAt === undefined ? {} : { lastSyncedAt }),
      };
    });
  }

  async listUnsyncedCheckpoints(serverUrl: string, limit: number): Promise<Checkpoint[]> {
    return this.run(() => {
      if (!Number.isInteger(limit) || limit < 1) {
        throw new ValidationError('Unsynced checkpoint limit must be a positive integer.');
      }
      return this.statement(LIST_UNSYNCED_CHECKPOINTS_SQL).all(serverUrl, limit).map(checkpointFromRow);
    });
  }

  async markCheckpointsSynced(
    serverUrl: string,
    checkpointIds: readonly string[],
    syncedAt: string,
  ): Promise<void> {
    this.run((db) => {
      timestampValue(syncedAt, 'syncedAt');
      if (checkpointIds.length === 0) {
        return;
      }
      const mark = db.transaction(() => {
        const stmt = this.statement(MARK_CHECKPOINT_SYNCED_SQL);
        for (const id of checkpointIds) {
          stmt.run(serverUrl, id, syncedAt);
        }
      });
      mark.immediate();
    });
  }

  async applySyncPull(
    serverUrl: string,
    payload: SyncPullApplyInput,
    syncedAt: string,
  ): Promise<SyncPullApplyResult> {
    return this.run((db) => {
      timestampValue(syncedAt, 'syncedAt');
      const apply = db.transaction((): SyncPullApplyResult => {
        let projectsUpserted = 0;
        let aliasesUpserted = 0;
        let threadsUpserted = 0;
        let checkpointsInserted = 0;

        for (const project of payload.projects) {
          const existingRow: unknown = this.statement(SELECT_PROJECT_BY_KEY_SQL).get(project.id, project.id);
          if (existingRow === undefined) {
            this.statement(INSERT_PROJECT_SQL).get(
              project.id,
              project.displayName,
              project.remoteUrl ?? null,
              project.createdAt,
            );
            projectsUpserted += 1;
          } else if (project.remoteUrl !== undefined) {
            const changed = this.statement(UPDATE_PROJECT_REMOTE_SQL).run(project.remoteUrl, project.id).changes;
            if (changed > 0) {
              projectsUpserted += 1;
            }
          }
        }

        for (const alias of payload.projectAliases) {
          if (this.statement(PROJECT_EXISTS_SQL).get(alias.projectId) === undefined) {
            continue;
          }
          const existingAlias = aliasTarget(this.statement(SELECT_ALIAS_SQL).get(alias.alias));
          if (existingAlias === undefined && this.statement(PROJECT_EXISTS_SQL).get(alias.alias) === undefined) {
            this.statement(INSERT_ALIAS_SQL).run(alias.alias, alias.projectId, alias.createdAt);
            aliasesUpserted += 1;
          }
        }

        const remoteThreads = new Map(payload.threads.map((t) => [t.id, t]));
        const insertedThreadIds = new Set<string>();
        const touchedThreadIds = new Set<string>();

        for (const thread of payload.threads) {
          if (this.statement(PROJECT_EXISTS_SQL).get(thread.projectId) === undefined) {
            continue;
          }
          const existing = this.readThread(thread.id);
          if (existing === null) {
            const initial: Thread = {
              id: thread.id,
              projectId: thread.projectId,
              title: thread.title,
              status: thread.status,
              ...(thread.latestBranch === undefined ? {} : { latestBranch: thread.latestBranch }),
              ...(thread.latestCheckpointId === undefined ? {} : { latestCheckpointId: thread.latestCheckpointId }),
              ...(thread.latestSummary === undefined ? {} : { latestSummary: thread.latestSummary }),
              ...(thread.latestNextStep === undefined ? {} : { latestNextStep: thread.latestNextStep }),
              createdAt: thread.createdAt,
              updatedAt: thread.updatedAt,
              ...(thread.completedAt === undefined ? {} : { completedAt: thread.completedAt }),
              ...(thread.archivedAt === undefined ? {} : { archivedAt: thread.archivedAt }),
            };
            this.statement(INSERT_THREAD_SQL).run(...threadParams(initial));
            threadsUpserted += 1;
            insertedThreadIds.add(thread.id);
          }
          touchedThreadIds.add(thread.id);
        }

        const markStmt = this.statement(MARK_CHECKPOINT_SYNCED_SQL);
        for (const cp of payload.checkpoints) {
          if (this.readThread(cp.threadId) === null) {
            continue;
          }
          const changes = this.statement(INSERT_CHECKPOINT_OR_IGNORE_SQL).run(
            cp.id,
            cp.threadId,
            cp.source,
            cp.type,
            cp.summary,
            cp.nextStep ?? null,
            cp.branch ?? null,
            cp.createdAt,
          ).changes;
          if (changes > 0) {
            checkpointsInserted += 1;
          }
          markStmt.run(serverUrl, cp.id, syncedAt);
          touchedThreadIds.add(cp.threadId);
        }

        for (const threadId of touchedThreadIds) {
          const existing = this.readThread(threadId);
          if (existing === null) {
            continue;
          }
          const remote = remoteThreads.get(threadId);
          const title = remote !== undefined && remote.titleUpdatedAt >= existing.updatedAt
            ? remote.title
            : existing.title;
          const archivedAt =
            remote?.archivedAt !== undefined && existing.archivedAt !== undefined
              ? (remote.archivedAt >= existing.archivedAt ? remote.archivedAt : existing.archivedAt)
              : (remote?.archivedAt ?? existing.archivedAt);
          const storedCheckpoints = this.statement(LIST_THREAD_CHECKPOINTS_ASC_SQL).all(threadId).map(checkpointFromRow);
          const initialBranch = existing.latestBranch ?? remote?.latestBranch;
          const folded = foldThreadCheckpoints(
            {
              id: existing.id,
              projectId: existing.projectId,
              title,
              createdAt: existing.createdAt,
              ...(initialBranch === undefined ? {} : { latestBranch: initialBranch }),
            },
            storedCheckpoints,
            {
              ...(remote?.latestCheckpointId === undefined ? {} : { remoteLatestCheckpointId: remote.latestCheckpointId }),
              ...(remote === undefined ? {} : { remoteStatus: remote.status }),
              ...(remote?.completedAt === undefined ? {} : { remoteCompletedAt: remote.completedAt }),
              ...(archivedAt === undefined ? {} : { archivedAt }),
            },
          );
          if (JSON.stringify(folded) !== JSON.stringify(existing)) {
            this.statement(UPDATE_THREAD_SQL).run(...threadUpdateParams(folded));
            if (!insertedThreadIds.has(threadId)) {
              threadsUpserted += 1;
            }
          }
          if (folded.status === 'completed' || folded.archivedAt !== undefined) {
            this.statement(CLEAR_PROJECT_ACTIVE_THREAD_IF_MATCH_SQL).run(folded.projectId, folded.id);
          }
        }

        this.statement(UPSERT_SYNC_STATE_SQL).run(serverUrl, payload.cursor, syncedAt);
        return {
          projectsUpserted,
          aliasesUpserted,
          threadsUpserted,
          checkpointsInserted,
          cursor: payload.cursor,
        };
      });
      return apply.immediate();
    });
  }

  private readThread(id: string): Thread | null {
    const row: unknown = this.statement(SELECT_THREAD_SQL).get(id);
    return row === undefined ? null : threadFromRow(row);
  }

  /** Must run inside a write transaction. */
  private ensureProjectRow(ref: ProjectRef, createdAt: string): Project {
    const existing: unknown = this.statement(SELECT_PROJECT_BY_KEY_SQL).get(ref.key, ref.key);
    if (existing !== undefined) {
      return projectFromRow(existing);
    }
    const row: unknown = this.statement(INSERT_PROJECT_SQL).get(
      ref.key,
      ref.displayName,
      ref.remoteUrl ?? null,
      createdAt,
    );
    return projectFromRow(row);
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
    const existing = this.statements.get(sql);
    if (existing !== undefined) {
      return existing;
    }
    const prepared = db.prepare(sql);
    if (this.statements.size >= MAX_CACHED_STATEMENTS) {
      const oldest = this.statements.keys().next().value;
      if (oldest !== undefined) {
        this.statements.delete(oldest);
      }
    }
    this.statements.set(sql, prepared);
    return prepared;
  }
}

const copyCheckpoint = (checkpoint: Checkpoint): Checkpoint => ({
  id: checkpoint.id,
  threadId: checkpoint.threadId,
  source: checkpoint.source,
  type: checkpoint.type,
  summary: checkpoint.summary,
  ...(checkpoint.nextStep === undefined ? {} : { nextStep: checkpoint.nextStep }),
  ...(checkpoint.branch === undefined ? {} : { branch: checkpoint.branch }),
  createdAt: checkpoint.createdAt,
});
