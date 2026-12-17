import { randomUUID } from 'node:crypto';
import {
  MAX_PAGE_LIMIT,
  OPEN_THREAD_STATUSES,
  ValidationError,
  isOpenThread,
  normalizeProjectKey,
  projectDisplayName,
  stripUrlCredentials,
  timestampValue,
} from '../storage/contracts.js';
import type {
  Checkpoint,
  CheckpointSource,
  CheckpointType,
  Project,
  ProjectRef,
  RecordCheckpointCommand,
  RecordCheckpointResult,
  StorageAdapter,
  Thread,
  ThreadStatus,
} from '../storage/contracts.js';
import { redactText, redactWithReport, type RedactionOptions } from './redaction/index.js';
import { stripUnsafeChars } from './views/budget.js';

const TITLE_MAX_LENGTH = 80;
const BRANCH_MAX_LENGTH = 255;
const GIT_SCP_PREFIX_RE = /^(git@)([^\s:/\\]+:.*)$/i;

/** Raw capture from a CLI, hook, or MCP tool; redacted and normalized before storage. */
export type RecordInput = {
  source: CheckpointSource;
  summary: string;
  nextStep?: string;
  type?: CheckpointType;
  status?: ThreadStatus;
  /** Appends to this thread; otherwise the thread is resolved from the project's active pointer. */
  threadId?: string;
  /** Any project name, path, or remote; normalized to a project key. */
  project?: string;
  /** Preferred over project for the key when present. */
  remoteUrl?: string;
  /** Optional Git branch metadata recorded on the checkpoint. */
  branch?: string;
  /** Title for an auto-created thread; defaults to the start of the summary. */
  title?: string;
  /** Deterministic checkpoint ID (e.g. `git-commit-<sha>`) so retries dedupe; defaults to a UUID. */
  id?: string;
  /** Canonical ISO UTC event time; defaults to now. */
  createdAt?: string;
};

export type ProjectTargetInput = {
  project?: string;
  remoteUrl?: string;
};

export type StartThreadInput = ProjectTargetInput & {
  source: CheckpointSource;
  title: string;
  note?: string;
  nextStep?: string;
  branch?: string;
  setActive?: boolean;
  createdAt?: string;
};

export type StartThreadResult = {
  project: Project;
  thread: Thread;
  checkpoint: Checkpoint | null;
};

export type ListOpenThreadsResult = {
  project: Project;
  threads: Thread[];
  activeThreadId: string | null;
};

export type SwitchThreadInput = ProjectTargetInput & {
  query: string;
};

export type SwitchThreadResult =
  | { readonly kind: 'switched'; readonly project: Project; readonly thread: Thread }
  | { readonly kind: 'not_found'; readonly project: Project | null; readonly candidates: readonly Thread[] }
  | { readonly kind: 'ambiguous'; readonly project: Project; readonly candidates: readonly Thread[] };

export type CompleteActiveThreadInput = ProjectTargetInput & {
  source: CheckpointSource;
  note?: string;
  branch?: string;
  createdAt?: string;
};

export type ThreadServiceStorage = Pick<
  StorageAdapter,
  | 'recordCheckpoint'
  | 'ensureProject'
  | 'findProject'
  | 'createThread'
  | 'getActiveThread'
  | 'setActiveThread'
  | 'listThreads'
>;

export type ThreadServiceOptions = {
  storage: ThreadServiceStorage;
  now?: () => Date;
  newId?: () => string;
  redaction?: RedactionOptions;
};

export type RecordResult = RecordCheckpointResult & {
  readonly redactedRules?: readonly string[];
};

export type ThreadService = {
  record(input: RecordInput): Promise<RecordResult>;
  startThread(input: StartThreadInput): Promise<StartThreadResult>;
  listOpenThreads(input: ProjectTargetInput): Promise<ListOpenThreadsResult | null>;
  switchThread(input: SwitchThreadInput): Promise<SwitchThreadResult>;
  completeActiveThread(input: CompleteActiveThreadInput): Promise<RecordCheckpointResult | null>;
};

const DEFAULT_TYPE_FOR_STATUS: Record<ThreadStatus, CheckpointType> = {
  in_progress: 'progress',
  blocked: 'blocked',
  completed: 'completed',
};

const defaultTitle = (summary: string): string => {
  return summary.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX_LENGTH);
};

/** Safe human-readable title with fallback for blank or legacy null titles. */
export const displayTitle = (thread: Pick<Thread, 'title' | 'latestSummary'>): string => {
  const title = typeof thread.title === 'string' ? stripUnsafeChars(thread.title).replace(/\s+/g, ' ').trim() : '';
  if (title !== '') {
    return title;
  }
  const summary = thread.latestSummary === undefined
    ? ''
    : stripUnsafeChars(thread.latestSummary).replace(/\s+/g, ' ').trim();
  return summary !== '' ? summary : '(untitled)';
};

/** Strips terminal escapes and control characters, drops empty/HEAD placeholders, and redacts any embedded secrets. */
export const sanitizeBranch = (
  branch: string | undefined,
  redaction?: RedactionOptions,
): string | undefined => {
  if (branch === undefined) {
    return undefined;
  }
  const cleaned = stripUnsafeChars(branch).replace(/[\r\n\t]/g, '').trim();
  if (cleaned === '' || cleaned === 'HEAD') {
    return undefined;
  }
  return redactText(cleaned, redaction).slice(0, BRANCH_MAX_LENGTH);
};

const sanitizeRemoteUrl = (rawUrl: string, redaction?: RedactionOptions): string => {
  const stripped = stripUnsafeChars(stripUrlCredentials(rawUrl)).replace(/[\r\n\t]/g, '').trim();
  const gitScp = GIT_SCP_PREFIX_RE.exec(stripped);
  if (gitScp?.[1] !== undefined && gitScp[2] !== undefined) {
    return `${gitScp[1]}${redactText(gitScp[2], redaction)}`;
  }
  return redactText(stripped, redaction);
};

const toProjectRef = (input: ProjectTargetInput, redaction?: RedactionOptions): ProjectRef => {
  const rawRemote = input.remoteUrl === undefined ? undefined : stripUrlCredentials(input.remoteUrl);
  const rawProject = rawRemote ?? input.project;
  if (rawProject === undefined) {
    throw new ValidationError('A project or remote URL is required when no thread ID is given.');
  }
  const key = normalizeProjectKey(rawProject);
  const rawDisplay = projectDisplayName(input.project ?? rawProject, key);
  const displayName = stripUnsafeChars(redactText(rawDisplay, redaction)).replace(/\s+/g, ' ').trim() || key;
  const remoteUrl = rawRemote === undefined ? undefined : sanitizeRemoteUrl(rawRemote, redaction);
  return {
    key,
    displayName,
    ...(remoteUrl === undefined ? {} : { remoteUrl }),
  };
};

/** Deterministic matching for `wl use` / `switch_thread`: exact ID, ID prefix, then title substring. */
export const matchOpenThreads = (threads: readonly Thread[], query: string): Thread[] => {
  const q = query.trim().toLowerCase();
  if (q === '') {
    return [];
  }
  const exactId = threads.find((thread) => thread.id.toLowerCase() === q);
  if (exactId !== undefined) {
    return [exactId];
  }
  const prefixMatches = threads.filter((thread) => thread.id.toLowerCase().startsWith(q));
  if (prefixMatches.length > 0) {
    return prefixMatches;
  }
  return threads.filter((thread) => thread.title.toLowerCase().includes(q));
};

const buildRecordCommand = (
  input: RecordInput,
  context: { id: string; threadId: string; createdAt: string; redaction?: RedactionOptions },
): { command: RecordCheckpointCommand; redactedRules: readonly string[] } => {
  const matchedRules = new Set<string>();
  const redact = (text: string): string => {
    const report = redactWithReport(stripUnsafeChars(text), context.redaction);
    for (const ruleId of report.ruleIds) {
      matchedRules.add(ruleId);
    }
    return report.text;
  };

  const summary = redact(input.summary);
  const rawNextStep = input.nextStep?.trim();
  const nextStep = rawNextStep === undefined || rawNextStep === '' ? undefined : redact(rawNextStep);
  const branch = sanitizeBranch(input.branch, context.redaction);
  const type = input.type ?? (input.status === undefined ? 'progress' : DEFAULT_TYPE_FOR_STATUS[input.status]);

  const checkpoint = {
    id: context.id,
    source: input.source,
    type,
    summary,
    ...(nextStep === undefined ? {} : { nextStep }),
    ...(branch === undefined ? {} : { branch }),
    createdAt: context.createdAt,
  };
  const status = input.status === undefined ? {} : { status: input.status };

  if (input.threadId !== undefined) {
    return {
      command: { checkpoint, ...status, target: { kind: 'thread', threadId: input.threadId } },
      redactedRules: [...matchedRules],
    };
  }

  const project = toProjectRef(input, context.redaction);
  const title = input.title === undefined ? defaultTitle(summary) : redact(input.title);
  return {
    command: {
      checkpoint,
      ...status,
      target: {
        kind: 'resolve',
        project,
        newThread: {
          id: context.threadId,
          title,
        },
      },
    },
    redactedRules: [...matchedRules],
  };
};

/** Pure mapping from capture input to a storage command; redacts all free text. */
export const toRecordCommand = (
  input: RecordInput,
  context: { id: string; threadId: string; createdAt: string; redaction?: RedactionOptions },
): RecordCheckpointCommand => buildRecordCommand(input, context).command;

export const createThreadService = (options: ThreadServiceOptions): ThreadService => {
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const redact = (text: string): string => redactText(stripUnsafeChars(text), options.redaction);

  return {
    async record(input) {
      const { command, redactedRules } = buildRecordCommand(input, {
        id: input.id ?? newId(),
        threadId: newId(),
        createdAt: input.createdAt ?? now().toISOString(),
        ...(options.redaction === undefined ? {} : { redaction: options.redaction }),
      });
      const result = await options.storage.recordCheckpoint(command);
      return redactedRules.length === 0 ? result : { ...result, redactedRules };
    },

    async startThread(input) {
      const title = redact(input.title).replace(/\s+/g, ' ').trim();
      if (title === '') {
        throw new ValidationError('Thread title cannot be empty.');
      }
      const createdAt = input.createdAt ?? now().toISOString();
      timestampValue(createdAt, 'Thread.createdAt');
      const projectRef = toProjectRef(input, options.redaction);
      const branch = sanitizeBranch(input.branch, options.redaction);

      const hasInitialCheckpoint = input.note !== undefined || input.nextStep !== undefined;
      const initialSummary = hasInitialCheckpoint ? redact(input.note ?? `Started: ${title}`).trim() : undefined;
      if (hasInitialCheckpoint && (initialSummary === undefined || initialSummary === '')) {
        throw new ValidationError('Initial checkpoint note cannot be empty.');
      }
      const initialNextStep = input.nextStep === undefined ? undefined : redact(input.nextStep);

      const activate = input.setActive ?? true;
      const project = await options.storage.ensureProject(projectRef, createdAt);
      let thread = await options.storage.createThread({
        id: newId(),
        projectId: project.id,
        title,
        ...(branch === undefined ? {} : { latestBranch: branch }),
        activate,
        createdAt,
      });

      let checkpoint: Checkpoint | null = null;
      if (initialSummary !== undefined) {
        const recorded = await options.storage.recordCheckpoint({
          checkpoint: {
            id: newId(),
            source: input.source,
            type: 'start',
            summary: initialSummary,
            ...(initialNextStep === undefined ? {} : { nextStep: initialNextStep }),
            ...(branch === undefined ? {} : { branch }),
            createdAt,
          },
          status: 'in_progress',
          target: { kind: 'thread', threadId: thread.id },
        });
        thread = recorded.thread;
        checkpoint = recorded.checkpoint;
      }

      return {
        project: activate ? { ...project, activeThreadId: thread.id } : project,
        thread,
        checkpoint,
      };
    },

    async listOpenThreads(input) {
      const projectRef = toProjectRef(input, options.redaction);
      const project = await options.storage.findProject(projectRef.key);
      if (project === null) {
        return null;
      }
      const threads = await options.storage.listThreads({
        projectId: project.id,
        status: OPEN_THREAD_STATUSES,
        limit: MAX_PAGE_LIMIT,
      });
      return { project, threads, activeThreadId: project.activeThreadId };
    },

    async switchThread(input) {
      const projectRef = toProjectRef(input, options.redaction);
      const project = await options.storage.findProject(projectRef.key);
      if (project === null) {
        return { kind: 'not_found', project: null, candidates: [] };
      }
      const openThreads = await options.storage.listThreads({
        projectId: project.id,
        status: OPEN_THREAD_STATUSES,
        limit: MAX_PAGE_LIMIT,
      });
      const matches = matchOpenThreads(openThreads, input.query);
      if (matches.length === 0) {
        return { kind: 'not_found', project, candidates: openThreads };
      }
      if (matches.length > 1) {
        return { kind: 'ambiguous', project, candidates: matches };
      }
      const [match] = matches;
      if (match === undefined) {
        return { kind: 'not_found', project, candidates: openThreads };
      }
      await options.storage.setActiveThread(project.id, match.id);
      return { kind: 'switched', project: { ...project, activeThreadId: match.id }, thread: match };
    },

    async completeActiveThread(input) {
      const projectRef = toProjectRef(input, options.redaction);
      const project = await options.storage.findProject(projectRef.key);
      if (project === null) {
        return null;
      }
      const active = await options.storage.getActiveThread(project.id);
      if (active === null || !isOpenThread(active)) {
        return null;
      }
      const createdAt = input.createdAt ?? now().toISOString();
      const summary = redact(input.note ?? `Completed: ${displayTitle(active)}`);
      const branch = sanitizeBranch(input.branch, options.redaction);
      return options.storage.recordCheckpoint({
        checkpoint: {
          id: newId(),
          source: input.source,
          type: 'completed',
          summary,
          ...(branch === undefined ? {} : { branch }),
          createdAt,
        },
        status: 'completed',
        target: { kind: 'thread', threadId: active.id },
      });
    },
  };
};
