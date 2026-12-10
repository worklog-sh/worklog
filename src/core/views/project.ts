import { NotFoundError } from '../../storage/errors.js';
import { normalizeProjectKey } from '../../storage/project-key.js';
import type { Project, Thread, ThreadStatus } from '../../storage/types.js';
import { isStale } from '../thread-queries.js';
import type { ThreadView, ViewStorage } from './types.js';

export const OPEN_STATUSES: readonly ThreadStatus[] = ['in_progress', 'blocked'];
export const ALL_STATUSES: readonly ThreadStatus[] = ['in_progress', 'blocked', 'completed'];

/** A --project value that normalizes to a key with no matching project or alias. */
export class UnknownProjectError extends NotFoundError {
  readonly key: string;
  readonly knownProjects: readonly string[];

  constructor(key: string, knownProjects: readonly string[]) {
    const known = knownProjects.length === 0 ? 'none yet' : knownProjects.join(', ');
    super(`Unknown project "${key}". Known projects: ${known}.`);
    this.key = key;
    this.knownProjects = knownProjects;
  }
}

/** Normalizes a project name, path, or remote and finds it by alias or ID. */
export const resolveProject = async (storage: ViewStorage, raw: string): Promise<Project> => {
  const key = normalizeProjectKey(raw);
  const project = await storage.findProject(key);
  if (project !== null) {
    return project;
  }
  const known = (await storage.listProjects()).map(({ id }) => id);
  throw new UnknownProjectError(key, known);
};

export const projectIndex = async (storage: ViewStorage): Promise<Map<string, Project>> => {
  const projects = await storage.listProjects();
  return new Map(projects.map((project) => [project.id, project]));
};

export const projectNames = async (storage: ViewStorage): Promise<Map<string, string>> => {
  const projects = await storage.listProjects();
  return new Map(projects.map((project) => [project.id, project.displayName]));
};

const displayTitle = (thread: Thread): string => {
  const title = typeof thread.title === 'string' ? thread.title.trim() : '';
  if (title !== '') {
    return title;
  }
  const summary = thread.latestSummary?.trim() ?? '';
  return summary !== '' ? summary : '(untitled)';
};

export const toThreadView = (
  thread: Thread,
  projectName: string,
  now: Date,
  active: boolean = false,
): ThreadView => ({
  id: thread.id,
  projectId: thread.projectId,
  projectName,
  title: displayTitle(thread),
  status: thread.status,
  active,
  branch: thread.latestBranch ?? null,
  summary: thread.latestSummary ?? null,
  nextStep: thread.latestNextStep ?? null,
  updatedAt: thread.updatedAt,
  archived: thread.archivedAt !== undefined,
  stale: isStale(thread, now),
});
