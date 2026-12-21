import { detectBranchDrift, shortId, singleLine } from '../../core/index.js';
import {
  InvalidTransitionError,
  MAX_PAGE_LIMIT,
  NotFoundError,
  isCheckpointSource,
  isThreadStatus,
  normalizeProjectKey,
} from '../../storage/contracts.js';
import type {
  RecordCheckpointResult,
  StorageAdapter,
  Thread,
  ThreadStatus,
} from '../../storage/contracts.js';
import { CliError, UsageError } from '../errors.js';
import {
  optionalText,
  resolveCliBranch,
  resolveCliProject,
  withApp,
  type ResolvedProject,
} from '../project.js';
import type { CommandHandler } from '../types.js';
import { isGitHookEnv, renderAddConfirmation, renderBranchDriftHint } from '../ui/index.js';
import { booleanOption, themeForCommand } from './io.js';

export const SUMMARY_PREVIEW_LENGTH = 72;

export type AddJsonPayload = {
  readonly threadId: string;
  readonly checkpointId: string;
  readonly projectId: string;
  readonly title: string;
  readonly status: ThreadStatus;
  readonly summary: string;
  readonly nextStep: string | null;
  readonly branch: string | null;
  readonly threadCreated: boolean;
  readonly reopened: boolean;
  readonly activeThreadCleared: boolean;
  readonly branchHint?: string;
};

export const ADD_HELP = [
  'Usage: worklog add "<note>" [options]',
  '       wl "<note>" [options]',
  '',
  'Log a checkpoint on the active thread for this project.',
  '',
  'Options:',
  '  -p, --project <name>   Project (default: from Git, then defaultProject, then folder name)',
  '  -s, --status <status>  in_progress | blocked | completed (default: in_progress)',
  '  -n, --next <text>      Next step',
  '  -t, --thread <id>      Append to this thread instead of the active one',
  '  -b, --branch <name>    Git branch metadata (default: auto-detected from .git/HEAD)',
  '      --source <source>  manual | git | agent (default: manual)',
  '      --json             Output as a JSON object',
  '      --jsonl            Output as a single-line JSON object',
  '      --db <path>        Database path for this run',
  '  -h, --help             Show this help',
  '',
  'Use "wl -- <note>" when the note starts with a command name or a dash.',
].join('\n');

const summarizePreview = (summary: string): string => {
  const oneLine = singleLine(summary);
  return oneLine.length > SUMMARY_PREVIEW_LENGTH
    ? `${oneLine.slice(0, SUMMARY_PREVIEW_LENGTH - 3).trimEnd()}...`
    : oneLine;
};

export const formatConfirmation = (result: RecordCheckpointResult): string => {
  const preview = summarizePreview(result.checkpoint.summary);
  const suffix = result.threadCreated ? ' (new thread)' : result.reopened ? ' (reopened)' : '';
  return `[${result.thread.projectId}] (${result.thread.status}) Logged checkpoint: ${preview}${suffix}`;
};

export const formatThreadLabel = (thread: Pick<Thread, 'id' | 'title'>): string => {
  const collapsed = typeof thread.title === 'string' ? singleLine(thread.title) : '';
  return collapsed !== '' ? collapsed : shortId(thread.id);
};

export const formatBranchDriftHint = (
  currentBranch: string,
  thread: Pick<Thread, 'id' | 'title'>,
): string => {
  const safeBranch = singleLine(currentBranch);
  const threadLabel = formatThreadLabel(thread);
  return `Hint: branch "${safeBranch}" is new to thread "${threadLabel}". New task? Run: wl start "<title>"`;
};

const lookupExistingActiveThread = async (
  storage: StorageAdapter,
  resolved: ResolvedProject | null,
): Promise<Thread | null> => {
  if (resolved === null) {
    return null;
  }
  const projectKey = normalizeProjectKey(resolved.remoteUrl ?? resolved.project);
  const project = await storage.findProject(projectKey);
  return project === null ? null : storage.getActiveThread(project.id);
};

const collectPriorBranches = async (
  storage: StorageAdapter,
  threadId: string,
  newCheckpointId: string,
  fallbackBranch?: string,
): Promise<readonly (string | null)[]> => {
  const branches: (string | null)[] = [];
  let offset = 0;
  for (;;) {
    const page = await storage.listCheckpoints({
      threadId,
      order: 'asc',
      limit: MAX_PAGE_LIMIT,
      offset,
    });
    for (const checkpoint of page) {
      if (checkpoint.id !== newCheckpointId) {
        branches.push(checkpoint.branch ?? null);
      }
    }
    if (page.length < MAX_PAGE_LIMIT) {
      break;
    }
    offset += page.length;
  }
  if (branches.every((entry) => entry === null) && fallbackBranch !== undefined) {
    return [fallbackBranch];
  }
  return branches;
};

const buildAddJsonPayload = (
  result: RecordCheckpointResult,
  branchHint?: string,
): AddJsonPayload => ({
  threadId: result.thread.id,
  checkpointId: result.checkpoint.id,
  projectId: result.thread.projectId,
  title: formatThreadLabel(result.thread),
  status: result.thread.status,
  summary: result.checkpoint.summary,
  nextStep: result.checkpoint.nextStep ?? null,
  branch: result.checkpoint.branch ?? null,
  threadCreated: result.threadCreated,
  reopened: result.reopened,
  activeThreadCleared: result.activeThreadCleared,
  ...(branchHint === undefined ? {} : { branchHint }),
});

export const handler: CommandHandler = {
  help: ADD_HELP,
  options: {
    project: { type: 'string', short: 'p' },
    status: { type: 'string', short: 's' },
    next: { type: 'string', short: 'n' },
    thread: { type: 'string', short: 't' },
    branch: { type: 'string', short: 'b' },
    source: { type: 'string' },
    json: { type: 'boolean' },
    jsonl: { type: 'boolean' },
    db: { type: 'string' },
  },
  allowPositionals: true,

  async run(ctx, { values, positionals }) {
    const summary = positionals.join(' ').trim();
    if (summary === '') {
      throw new UsageError('A note is required: wl "<note>"');
    }
    const status = optionalText(values, 'status') ?? 'in_progress';
    if (!isThreadStatus(status)) {
      throw new UsageError('--status must be one of: in_progress, blocked, completed.');
    }
    const source = optionalText(values, 'source') ?? 'manual';
    if (!isCheckpointSource(source)) {
      throw new UsageError('--source must be one of: manual, git, agent.');
    }
    const nextStep = optionalText(values, 'next');
    const threadId = optionalText(values, 'thread');
    const projectFlag = optionalText(values, 'project');
    const branchFlag = optionalText(values, 'branch');
    const asJson = booleanOption(values, 'json') === true;
    const asJsonl = booleanOption(values, 'jsonl') === true;
    const dbPath = optionalText(values, 'db');
    if (threadId !== undefined && projectFlag !== undefined) {
      throw new UsageError('--thread and --project cannot be used together.');
    }
    if (asJson && asJsonl) {
      throw new UsageError('Use either --json or --jsonl, not both.');
    }

    const { result, branchHint, driftBranch } = await withApp(ctx, dbPath, async (app, config) => {
      const resolved = threadId === undefined
        ? await resolveCliProject(ctx, {
            ...(projectFlag === undefined ? {} : { flag: projectFlag }),
            ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
          })
        : null;
      const branch = resolveCliBranch(branchFlag, resolved, ctx.cwd);
      const canCheckDrift = status !== 'completed'
        && source !== 'git'
        && branchFlag === undefined
        && !isGitHookEnv(ctx.env)
        && branch !== undefined
        && branch.trim() !== '';

      const priorThread = canCheckDrift
        ? await lookupExistingActiveThread(app.storage, resolved).catch(() => null)
        : null;

      const target = resolved === null
        ? { threadId: threadId! }
        : {
            project: resolved.project,
            ...(resolved.remoteUrl === undefined ? {} : { remoteUrl: resolved.remoteUrl }),
          };

      let recorded: RecordCheckpointResult;
      try {
        recorded = await app.threads.record({
          source,
          summary,
          status,
          ...(nextStep === undefined ? {} : { nextStep }),
          ...target,
          ...(branch === undefined ? {} : { branch }),
        });
      } catch (error) {
        if (error instanceof NotFoundError && threadId !== undefined) {
          throw new CliError(`thread "${threadId}" was not found.`, { cause: error });
        }
        if (error instanceof InvalidTransitionError && threadId !== undefined) {
          throw new CliError(`thread "${threadId}" is archived; log without --thread to start a new one.`, { cause: error });
        }
        throw error;
      }

      let computedHint: string | undefined;
      let computedBranch: string | undefined;
      const recordedBranch = recorded.checkpoint.branch;
      if (canCheckDrift && !recorded.threadCreated && branch !== undefined && recordedBranch !== undefined) {
        try {
          const fallbackBranch = priorThread?.id === recorded.thread.id ? priorThread.latestBranch : undefined;
          const priorBranches = await collectPriorBranches(
            app.storage,
            recorded.thread.id,
            recorded.checkpoint.id,
            fallbackBranch,
          );
          if (!priorBranches.includes(recordedBranch)) {
            const drift = detectBranchDrift({
              cwd: ctx.cwd,
              currentBranch: branch,
              priorBranches,
            });
            if (drift.drifted) {
              computedBranch = recordedBranch;
              computedHint = formatBranchDriftHint(recordedBranch, recorded.thread);
            }
          }
        } catch {
          // Drift hint is strictly advisory and must never fail a checkpoint write.
        }
      }

      return { result: recorded, branchHint: computedHint, driftBranch: computedBranch };
    });

    if (asJson) {
      ctx.io.stdout(JSON.stringify(buildAddJsonPayload(result, branchHint), null, 2));
      return;
    }
    if (asJsonl) {
      ctx.io.stdout(JSON.stringify(buildAddJsonPayload(result, branchHint)));
      return;
    }

    const theme = themeForCommand(ctx, 'add');
    ctx.io.stdout(
      theme.color
        ? renderAddConfirmation(result, summarizePreview(result.checkpoint.summary), theme)
        : formatConfirmation(result),
    );
    if (branchHint !== undefined && driftBranch !== undefined) {
      ctx.io.stdout(
        theme.color
          ? renderBranchDriftHint(driftBranch, formatThreadLabel(result.thread), theme)
          : branchHint,
      );
    }
  },
};
