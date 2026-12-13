import { NotFoundError, normalizeProjectKey } from '../../storage/contracts.js';
import type { Project, Thread, ThreadStatus } from '../../storage/contracts.js';
import { isStale } from '../thread-queries.js';
import { displayTitle } from '../thread-service.js';
import { stripUnsafeChars } from './budget.js';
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

export const toThreadView = (
  thread: Thread,
  projectName: string,
  now: Date,
  active: boolean = false,
): ThreadView => ({
  id: thread.id,
  projectId: thread.projectId,
  projectName: stripUnsafeChars(projectName),
  title: displayTitle(thread),
  status: thread.status,
  active,
  branch: thread.latestBranch === undefined ? null : stripUnsafeChars(thread.latestBranch),
  summary: thread.latestSummary === undefined ? null : stripUnsafeChars(thread.latestSummary),
  nextStep: thread.latestNextStep === undefined ? null : stripUnsafeChars(thread.latestNextStep),
  updatedAt: thread.updatedAt,
  archived: thread.archivedAt !== undefined,
  stale: isStale(thread, now),
});
