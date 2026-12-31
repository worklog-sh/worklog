import type { CheckpointFilter, ThreadFilter } from '../types.js';
import { normalizeFilterValues } from '../validation.js';

export type SqlQuery = {
  readonly sql: string;
  readonly params: readonly (string | number)[];
};

const THREAD_COLUMN_NAMES = [
  'id',
  'project_id',
  'title',
  'latest_branch',
  'status',
  'latest_checkpoint_id',
  'latest_summary',
  'latest_next_step',
  'created_at',
  'updated_at',
  'completed_at',
  'archived_at',
] as const;

export const PROJECT_COLUMNS = 'id, display_name, remote_url, active_thread_id, created_at';
export const THREAD_COLUMNS = THREAD_COLUMN_NAMES.join(', ');
const PREFIXED_THREAD_COLUMNS = THREAD_COLUMN_NAMES.map((column) => `t.${column}`).join(', ');
export const CHECKPOINT_COLUMNS = 'id, thread_id, source, type, summary, next_step, branch, created_at';

export const SELECT_PROJECT_BY_KEY_SQL = `
SELECT ${PROJECT_COLUMNS} FROM projects
WHERE id = coalesce((SELECT project_id FROM project_aliases WHERE alias = ?), ?)`;
export const SELECT_PROJECT_BY_ID_SQL = `SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`;
export const INSERT_PROJECT_SQL = `
INSERT INTO projects (${PROJECT_COLUMNS}) VALUES (?, ?, ?, NULL, ?)
RETURNING ${PROJECT_COLUMNS}`;
export const UPDATE_PROJECT_ACTIVE_THREAD_SQL =
  'UPDATE projects SET active_thread_id = ? WHERE id = ?';
export const CLEAR_PROJECT_ACTIVE_THREAD_IF_MATCH_SQL =
  'UPDATE projects SET active_thread_id = NULL WHERE id = ? AND active_thread_id = ?';
export const SELECT_ACTIVE_THREAD_SQL = `
SELECT ${PREFIXED_THREAD_COLUMNS} FROM projects p
JOIN threads t ON t.id = p.active_thread_id
WHERE p.id = coalesce((SELECT project_id FROM project_aliases WHERE alias = ?), ?)`;
export const LIST_PROJECTS_SQL = `SELECT ${PROJECT_COLUMNS} FROM projects ORDER BY id`;
export const LIST_ALIASES_SQL = 'SELECT alias, project_id, created_at FROM project_aliases ORDER BY alias ASC';
export const PROJECT_EXISTS_SQL = 'SELECT 1 AS found FROM projects WHERE id = ?';
export const SELECT_ALIAS_SQL = 'SELECT project_id FROM project_aliases WHERE alias = ?';
export const INSERT_ALIAS_SQL =
  'INSERT INTO project_aliases (alias, project_id, created_at) VALUES (?, ?, ?)';
export const UPDATE_PROJECT_REMOTE_SQL =
  'UPDATE projects SET remote_url = ? WHERE id = ? AND remote_url IS NULL';
export const SELECT_SYNC_STATE_SQL =
  'SELECT last_pull_cursor, last_synced_at FROM sync_state WHERE server_url = ?';
export const UPSERT_SYNC_STATE_SQL = `
INSERT INTO sync_state (server_url, last_pull_cursor, last_synced_at) VALUES (?, ?, ?)
ON CONFLICT (server_url) DO UPDATE SET
  last_pull_cursor = excluded.last_pull_cursor,
  last_synced_at = excluded.last_synced_at`;
export const LIST_UNSYNCED_CHECKPOINTS_SQL = `
SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints c
WHERE NOT EXISTS (
  SELECT 1 FROM sync_pushed_checkpoints s
  WHERE s.server_url = ? AND s.checkpoint_id = c.id
)
ORDER BY c.created_at ASC, c.id ASC
LIMIT ?`;
export const MARK_CHECKPOINT_SYNCED_SQL =
  'INSERT OR IGNORE INTO sync_pushed_checkpoints (server_url, checkpoint_id, pushed_at) VALUES (?, ?, ?)';
export const INSERT_CHECKPOINT_OR_IGNORE_SQL = `
INSERT OR IGNORE INTO checkpoints (${CHECKPOINT_COLUMNS})
VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
export const LIST_THREAD_CHECKPOINTS_ASC_SQL = `
SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints
WHERE thread_id = ? ORDER BY created_at ASC, id ASC`;

const THREAD_PLACEHOLDERS = new Array<string>(12).fill('?').join(', ');
export const INSERT_THREAD_SQL = `INSERT INTO threads (${THREAD_COLUMNS}) VALUES (${THREAD_PLACEHOLDERS})`;
export const UPDATE_THREAD_SQL = `
UPDATE threads SET
  title = ?, latest_branch = ?, status = ?, latest_checkpoint_id = ?, latest_summary = ?,
  latest_next_step = ?, updated_at = ?, completed_at = ?, archived_at = ?
WHERE id = ?`;
export const SELECT_THREAD_SQL = `SELECT ${THREAD_COLUMNS} FROM threads WHERE id = ?`;
/** Newest unarchived thread already past a late checkpoint's time; it absorbs the checkpoint unchanged. */
export const SELECT_NEWER_THREAD_SQL = `
SELECT ${THREAD_COLUMNS} FROM threads
WHERE project_id = ? AND archived_at IS NULL AND updated_at > ?
ORDER BY updated_at DESC, id ASC LIMIT 1`;
export const ARCHIVE_THREADS_SQL = `
UPDATE threads SET archived_at = ?
WHERE status = 'completed' AND archived_at IS NULL AND completed_at < ?`;

export const CHECKPOINT_EXISTS_SQL = 'SELECT 1 AS found FROM checkpoints WHERE id = ?';
export const INSERT_CHECKPOINT_SQL = `
INSERT INTO checkpoints (${CHECKPOINT_COLUMNS})
VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
export const SELECT_CHECKPOINT_SQL = `SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints WHERE id = ?`;

const placeholders = (count: number): string => new Array<string>(count).fill('?').join(', ');

const whereClause = (clauses: readonly string[]): string => {
  return clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`;
};

/** Adds `column IN (...)`; returns false when the list is empty and nothing can match. */
const addIn = (
  clauses: string[],
  params: (string | number)[],
  column: string,
  values: readonly string[] | undefined,
): boolean => {
  if (values === undefined) {
    return true;
  }
  if (values.length === 0) {
    return false;
  }
  clauses.push(`${column} IN (${placeholders(values.length)})`);
  params.push(...values);
  return true;
};

/** Returns null when the filter can match nothing (an empty array). */
export const buildThreadQuery = (
  filter: ThreadFilter,
  pagination: { limit: number; offset: number },
): SqlQuery | null => {
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (filter.includeArchived !== true) {
    clauses.push('archived_at IS NULL');
  }
  const ok =
    addIn(clauses, params, 'id', normalizeFilterValues(filter.ids)) &&
    addIn(clauses, params, 'status', normalizeFilterValues(filter.status)) &&
    addIn(clauses, params, 'project_id', normalizeFilterValues(filter.projectId));
  if (!ok) {
    return null;
  }
  if (filter.updatedSince !== undefined) {
    clauses.push('updated_at >= ?');
    params.push(filter.updatedSince);
  }
  if (filter.updatedBefore !== undefined) {
    clauses.push('updated_at < ?');
    params.push(filter.updatedBefore);
  }

  const direction = filter.order === 'asc' ? 'ASC' : 'DESC';
  params.push(pagination.limit, pagination.offset);
  return {
    sql:
      `SELECT ${THREAD_COLUMNS} FROM threads${whereClause(clauses)}` +
      ` ORDER BY updated_at ${direction}, id ASC LIMIT ? OFFSET ?`,
    params,
  };
};

/** Returns null when the filter can match nothing (an empty array). */
export const buildCheckpointQuery = (
  filter: CheckpointFilter,
  pagination: { limit: number; offset: number },
): SqlQuery | null => {
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  const ok =
    addIn(clauses, params, 'thread_id', normalizeFilterValues(filter.threadId)) &&
    addIn(clauses, params, 'source', normalizeFilterValues(filter.source)) &&
    addIn(clauses, params, 'type', normalizeFilterValues(filter.type));
  if (!ok) {
    return null;
  }

  const projectIds = normalizeFilterValues(filter.projectId);
  if (projectIds !== undefined) {
    if (projectIds.length === 0) {
      return null;
    }
    clauses.push(
      `thread_id IN (SELECT id FROM threads WHERE project_id IN (${placeholders(projectIds.length)}))`,
    );
    params.push(...projectIds);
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
