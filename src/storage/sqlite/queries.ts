import type { CheckpointFilter, ThreadFilter } from '../types.js';
import { normalizeFilterValues } from '../validation.js';

export type SqlQuery = {
  readonly sql: string;
  readonly params: readonly (string | number)[];
};

export const THREAD_COLUMNS = 'id, project, title, status, branch, created_at, updated_at';
export const CHECKPOINT_COLUMNS = 'id, thread_id, source, type, summary, next_step, created_at';

export const UPSERT_THREAD_SQL = `
INSERT INTO threads (${THREAD_COLUMNS})
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
  project    = excluded.project,
  title      = excluded.title,
  status     = excluded.status,
  branch     = excluded.branch,
  updated_at = excluded.updated_at
RETURNING ${THREAD_COLUMNS}`;

export const INSERT_THREAD_SQL = `
INSERT INTO threads (${THREAD_COLUMNS})
VALUES (?, ?, ?, ?, ?, ?, ?)
RETURNING ${THREAD_COLUMNS}`;

export const SELECT_THREAD_SQL = `SELECT ${THREAD_COLUMNS} FROM threads WHERE id = ?`;
export const SELECT_THREAD_STATE_SQL = 'SELECT status, updated_at FROM threads WHERE id = ?';
export const UPDATE_THREAD_STATE_SQL = 'UPDATE threads SET status = ?, updated_at = ? WHERE id = ?';
export const ARCHIVE_THREADS_SQL =
  "UPDATE threads SET status = 'archived' WHERE status = 'finished' AND updated_at < ?";

export const CHECKPOINT_EXISTS_SQL = 'SELECT 1 AS found FROM checkpoints WHERE id = ?';
export const INSERT_CHECKPOINT_SQL = `
INSERT INTO checkpoints (${CHECKPOINT_COLUMNS})
VALUES (?, ?, ?, ?, ?, ?, ?)`;
export const SELECT_CHECKPOINT_SQL = `SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints WHERE id = ?`;

const placeholders = (count: number): string => new Array<string>(count).fill('?').join(', ');

const whereClause = (clauses: readonly string[]): string => {
  return clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`;
};

/** Returns null when the filter can match nothing (an empty status array). */
export const buildThreadQuery = (filter: ThreadFilter): SqlQuery | null => {
  const clauses: string[] = [];
  const params: string[] = [];

  const statuses = normalizeFilterValues(filter.status);
  if (statuses !== undefined) {
    if (statuses.length === 0) {
      return null;
    }
    clauses.push(`status IN (${placeholders(statuses.length)})`);
    params.push(...statuses);
  }
  if (filter.project !== undefined) {
    clauses.push('project = ?');
    params.push(filter.project);
  }
  if (filter.branch !== undefined) {
    clauses.push('branch = ?');
    params.push(filter.branch);
  }

  return {
    sql: `SELECT ${THREAD_COLUMNS} FROM threads${whereClause(clauses)} ORDER BY updated_at DESC, id ASC`,
    params,
  };
};

/** Returns null when the filter can match nothing (an empty source or type array). */
export const buildCheckpointQuery = (
  filter: CheckpointFilter,
  pagination: { limit: number; offset: number },
): SqlQuery | null => {
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (filter.threadId !== undefined) {
    clauses.push('thread_id = ?');
    params.push(filter.threadId);
  }

  const sources = normalizeFilterValues(filter.source);
  if (sources !== undefined) {
    if (sources.length === 0) {
      return null;
    }
    clauses.push(`source IN (${placeholders(sources.length)})`);
    params.push(...sources);
  }

  const types = normalizeFilterValues(filter.type);
  if (types !== undefined) {
    if (types.length === 0) {
      return null;
    }
    clauses.push(`type IN (${placeholders(types.length)})`);
    params.push(...types);
  }

  if (filter.since !== undefined) {
    clauses.push('created_at >= ?');
    params.push(filter.since);
  }
  if (filter.until !== undefined) {
    clauses.push('created_at <= ?');
    params.push(filter.until);
  }

  const direction = filter.order === 'asc' ? 'ASC' : 'DESC';
  params.push(pagination.limit, pagination.offset);

  return {
    sql:
      `SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints${whereClause(clauses)}` +
      ` ORDER BY created_at ${direction}, id ASC LIMIT ? OFFSET ?`,
    params,
  };
};
