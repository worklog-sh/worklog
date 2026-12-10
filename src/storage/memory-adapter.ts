import type { StorageAdapter } from './adapter.js';
import {
  ConflictError,
  ConnectionError,
  InvalidTransitionError,
  NotFoundError,
  ValidationError,
} from './errors.js';
import { applyCheckpoint, assertNotArchived, initialThread, isOpenThread } from './lifecycle.js';
import type {
  Checkpoint,
  CheckpointFilter,
  NewThread,
  Project,
  ProjectRef,
  RecordCheckpointCommand,
  RecordCheckpointResult,
  Thread,
  ThreadFilter,
} from './types.js';
import {
  compareIds,
  compareThreads,
  normalizeFilterValues,
  timestampValue,
  validateNewThread,
  validatePagination,
  validateProjectKey,
  validateProjectRef,
  validateRecordCommand,
  validateThreadFilter,
} from './validation.js';

const clone = <T>(value: T): T => {
  try {
    return structuredClone(value);
  } catch (cause) {
    throw new ValidationError('Storage values must be structured-cloneable.', { cause });
  }
};

const matches = <T extends string>(filter: T | readonly T[] | undefined, value: T): boolean => {
  const values = normalizeFilterValues(filter);
  return values === undefined || values.includes(value);
};

const matchesThreadFilter = (thread: Thread, filter: ThreadFilter): boolean => {
  return (
    (filter.includeArchived === true || thread.archivedAt === undefined) &&
    (filter.ids === undefined || filter.ids.includes(thread.id)) &&
    matches(filter.status, thread.status) &&
    matches(filter.projectId, thread.projectId) &&
    (filter.updatedSince === undefined || thread.updatedAt >= filter.updatedSince) &&
    (filter.updatedBefore === undefined || thread.updatedAt < filter.updatedBefore)
  );
};

export class InMemoryStorageAdapter implements StorageAdapter {
  readonly kind = 'memory';

  private projects = new Map<string, Project>();

  private aliases = new Map<string, string>();

  private threads = new Map<string, Thread>();

  private checkpoints = new Map<string, Checkpoint>();

  private initialized = false;

  async init(): Promise<void> {
    this.initialized = true;
  }

  async close(): Promise<void> {
    this.initialized = false;
  }

  async ensureProject(ref: ProjectRef, createdAt: string): Promise<Project> {
    this.assertInitialized();
    validateProjectRef(ref);
    timestampValue(createdAt, 'Project.createdAt');
    return clone(this.ensureProjectIn(this.projects, ref, createdAt));
  }

  async findProject(key: string): Promise<Project | null> {
    this.assertInitialized();
    const project = this.lookupProject(key);
    return project === undefined ? null : clone(project);
  }

  async listProjects(): Promise<Project[]> {
    this.assertInitialized();
    return [...this.projects.values()]
      .sort((left, right) => compareIds(left.id, right.id))
      .map((project) => clone(project));
  }

  async addProjectAlias(alias: string, projectId: string, createdAt: string): Promise<void> {
    this.assertInitialized();
    validateProjectKey(alias, 'alias');
    timestampValue(createdAt, 'alias createdAt');
    if (!this.projects.has(projectId)) {
      throw new NotFoundError('The referenced project does not exist.');
    }
    const existing = this.aliases.get(alias);
    if (existing === projectId) {
      return;
    }
    if (existing !== undefined || this.projects.has(alias)) {
      throw new ConflictError('The alias is already used by another project.');
    }
    this.aliases.set(alias, projectId);
  }

  async createThread(thread: NewThread): Promise<Thread> {
    this.assertInitialized();
    validateNewThread(thread);
    if (this.threads.has(thread.id)) {
      throw new ConflictError('A thread with the same ID already exists.');
    }
    const project = this.projects.get(thread.projectId);
    if (project === undefined) {
      throw new NotFoundError('The referenced project does not exist.');
    }

    const stored = initialThread(clone(thread));
    this.threads.set(stored.id, stored);
    if (thread.activate === true) {
      this.projects.set(project.id, { ...project, activeThreadId: stored.id });
    }
    return clone(stored);
  }

  async updateThreadDetails(
    id: string,
    patch: { title?: string },
  ): Promise<Thread> {
    this.assertInitialized();
    const thread = this.threads.get(id);
    if (thread === undefined) {
      throw new NotFoundError('The referenced thread does not exist.');
    }
    assertNotArchived(thread);
    const updated: Thread = {
      ...thread,
      title: patch.title ?? thread.title,
    };
    validateNewThread(updated);

    this.threads.set(id, updated);
    return clone(updated);
  }

  async getActiveThread(projectId: string): Promise<Thread | null> {
    this.assertInitialized();
    const project = this.lookupProject(projectId);
    if (project === undefined || project.activeThreadId === null) {
      return null;
    }
    const thread = this.threads.get(project.activeThreadId);
    return thread === undefined ? null : clone(thread);
  }

  async setActiveThread(projectId: string, threadId: string | null): Promise<void> {
    this.assertInitialized();
    const project = this.lookupProject(projectId);
    if (project === undefined) {
      throw new NotFoundError('The referenced project does not exist.');
    }
    if (threadId === null) {
      this.projects.set(project.id, { ...project, activeThreadId: null });
      return;
    }
    const thread = this.threads.get(threadId);
    if (thread === undefined) {
      throw new NotFoundError('The referenced thread does not exist.');
    }
    if (thread.projectId !== project.id) {
      throw new ValidationError('The thread belongs to a different project.');
    }
    if (!isOpenThread(thread)) {
      throw new InvalidTransitionError('Only open threads can be set as active.');
    }
    this.projects.set(project.id, { ...project, activeThreadId: thread.id });
  }

  async getThreadById(id: string): Promise<Thread | null> {
    this.assertInitialized();
    const thread = this.threads.get(id);
    return thread === undefined ? null : clone(thread);
  }

  async listThreads(filter: ThreadFilter = {}): Promise<Thread[]> {
    this.assertInitialized();
    const { limit, offset } = validatePagination(filter);
    validateThreadFilter(filter);
    const sorted = [...this.threads.values()]
      .filter((thread) => matchesThreadFilter(thread, filter))
      .sort(compareThreads);
    if (filter.order === 'asc') {
      sorted.sort((left, right) =>
        compareIds(left.updatedAt, right.updatedAt) || compareIds(left.id, right.id));
    }
    return sorted.slice(offset, offset + limit).map((thread) => clone(thread));
  }

  async archiveCompletedThreads(completedBefore: string, archivedAt: string): Promise<number> {
    this.assertInitialized();
    timestampValue(completedBefore, 'archive cutoff');
    timestampValue(archivedAt, 'archivedAt');
    let archivedCount = 0;

    for (const thread of this.threads.values()) {
      if (
        thread.status === 'completed' &&
        thread.archivedAt === undefined &&
        thread.completedAt !== undefined &&
        thread.completedAt < completedBefore
      ) {
        this.threads.set(thread.id, { ...thread, archivedAt });
        archivedCount += 1;
      }
    }

    return archivedCount;
  }

  async recordCheckpoint(command: RecordCheckpointCommand): Promise<RecordCheckpointResult> {
    this.assertInitialized();
    validateRecordCommand(command);
    const input = clone(command);
    if (this.checkpoints.has(input.checkpoint.id)) {
      throw new ConflictError('A checkpoint with the same ID already exists.');
    }

    // Stage every change on copies, then commit them together.
    const projects = new Map(this.projects);
    const { current, threadCreated } = this.resolveTargetThread(input, projects);
    const checkpoint: Checkpoint = { ...input.checkpoint, threadId: current.id };
    const { thread, reopened } = applyCheckpoint(current, checkpoint, input.status);

    let activeThreadCleared = false;
    const project = projects.get(thread.projectId);
    if (project !== undefined) {
      if (threadCreated && thread.status !== 'completed') {
        projects.set(project.id, { ...project, activeThreadId: thread.id });
      } else if (thread.status === 'completed' && project.activeThreadId === thread.id) {
        projects.set(project.id, { ...project, activeThreadId: null });
        activeThreadCleared = true;
      }
    }

    this.projects = projects;
    this.threads.set(thread.id, thread);
    this.checkpoints.set(checkpoint.id, checkpoint);
    return { thread: clone(thread), checkpoint: clone(checkpoint), threadCreated, reopened, activeThreadCleared };
  }

  private resolveTargetThread(
    input: RecordCheckpointCommand,
    projects: Map<string, Project>,
  ): { current: Thread; threadCreated: boolean } {
    if (input.target.kind === 'thread') {
      const existing = this.threads.get(input.target.threadId);
      if (existing === undefined) {
        throw new NotFoundError('The referenced thread does not exist.');
      }
      return { current: existing, threadCreated: false };
    }
    const { project: ref, newThread } = input.target;
    const project = this.ensureProjectIn(projects, ref, input.checkpoint.createdAt);
    const active = project.activeThreadId === null ? undefined : this.threads.get(project.activeThreadId);
    if (active !== undefined && isOpenThread(active)) {
      return { current: active, threadCreated: false };
    }
    // A late checkpoint joins the thread that already moved past it instead of opening a new one.
    const newer = [...this.threads.values()]
      .filter((thread) =>
        thread.projectId === project.id &&
        thread.archivedAt === undefined &&
        thread.updatedAt > input.checkpoint.createdAt)
      .sort(compareThreads)[0];
    if (newer !== undefined) {
      return { current: newer, threadCreated: false };
    }
    if (this.threads.has(newThread.id)) {
      throw new ConflictError('A thread with the same ID already exists.');
    }
    return {
      current: initialThread({
        id: newThread.id,
        projectId: project.id,
        title: newThread.title,
        createdAt: input.checkpoint.createdAt,
      }),
      threadCreated: true,
    };
  }

  async getCheckpointById(id: string): Promise<Checkpoint | null> {
    this.assertInitialized();
    const checkpoint = this.checkpoints.get(id);
    return checkpoint === undefined ? null : clone(checkpoint);
  }

  async listCheckpoints(filter: CheckpointFilter = {}): Promise<Checkpoint[]> {
    this.assertInitialized();
    const { limit, offset } = validatePagination(filter);
    const since = filter.since === undefined
      ? undefined
      : timestampValue(filter.since, 'CheckpointFilter.since');
    const until = filter.until === undefined
      ? undefined
      : timestampValue(filter.until, 'CheckpointFilter.until');
    const threadIds = normalizeFilterValues(filter.threadId);
    const projectIds = normalizeFilterValues(filter.projectId);

    const matching = [...this.checkpoints.values()].filter((checkpoint) => {
      const createdAt = Date.parse(checkpoint.createdAt);
      const projectId = this.threads.get(checkpoint.threadId)?.projectId ?? '';
      return (
        (threadIds === undefined || threadIds.includes(checkpoint.threadId)) &&
        (projectIds === undefined || projectIds.includes(projectId)) &&
        matches(filter.source, checkpoint.source) &&
        matches(filter.type, checkpoint.type) &&
        (since === undefined || createdAt >= since) &&
        (until === undefined || createdAt <= until)
      );
    });
    matching.sort((left, right) => {
      const timeOrder = filter.order === 'asc'
        ? compareIds(left.createdAt, right.createdAt)
        : compareIds(right.createdAt, left.createdAt);
      return timeOrder || compareIds(left.id, right.id);
    });

    return matching.slice(offset, offset + limit).map((checkpoint) => clone(checkpoint));
  }

  private lookupProject(key: string): Project | undefined {
    const aliased = this.aliases.get(key);
    return this.projects.get(aliased ?? key);
  }

  private ensureProjectIn(
    projects: Map<string, Project>,
    ref: ProjectRef,
    createdAt: string,
  ): Project {
    const aliased = this.aliases.get(ref.key);
    const existing = projects.get(aliased ?? ref.key);
    if (existing !== undefined) {
      return existing;
    }
    const created: Project = {
      id: ref.key,
      displayName: ref.displayName,
      ...(ref.remoteUrl === undefined ? {} : { remoteUrl: ref.remoteUrl }),
      activeThreadId: null,
      createdAt,
    };
    projects.set(created.id, created);
    return created;
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new ConnectionError('Storage adapter is not initialized.');
    }
  }
}
