import { readGitBranch } from '../../core/git-branch.js';
import { InvalidTransitionError, NotFoundError } from '../../storage/errors.js';
import type { RecordCheckpointResult } from '../../storage/types.js';
import { isCheckpointSource, isThreadStatus } from '../../storage/validation.js';
import { CliError, UsageError } from '../errors.js';
import { optionalText, resolveCliProject, type ResolvedProject } from '../project.js';
import type { CommandHandler } from '../types.js';

export const SUMMARY_PREVIEW_LENGTH = 72;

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
  '      --db <path>        Database path for this run',
  '  -h, --help             Show this help',
  '',
  'Use "wl -- <note>" when the note starts with a command name or a dash.',
].join('\n');

export const formatConfirmation = (result: RecordCheckpointResult): string => {
  const oneLine = result.checkpoint.summary.replace(/\s+/g, ' ').trim();
  const preview = oneLine.length > SUMMARY_PREVIEW_LENGTH
    ? `${oneLine.slice(0, SUMMARY_PREVIEW_LENGTH - 3).trimEnd()}...`
    : oneLine;
  const suffix = result.threadCreated ? ' (new thread)' : result.reopened ? ' (reopened)' : '';
  return `[${result.thread.projectId}] (${result.thread.status}) Logged checkpoint: ${preview}${suffix}`;
};

export const handler: CommandHandler = {
  help: ADD_HELP,
  options: {
    project: { type: 'string', short: 'p' },
    status: { type: 'string', short: 's' },
    next: { type: 'string', short: 'n' },
    thread: { type: 'string', short: 't' },
    branch: { type: 'string', short: 'b' },
    source: { type: 'string' },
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
    const dbPath = optionalText(values, 'db');
    if (threadId !== undefined && projectFlag !== undefined) {
      throw new UsageError('--thread and --project cannot be used together.');
    }

    const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
    let target: { threadId: string } | Omit<ResolvedProject, 'source'>;
    if (threadId === undefined) {
      target = await resolveCliProject(ctx, {
        ...(projectFlag === undefined ? {} : { flag: projectFlag }),
        ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
      });
    } else {
      target = { threadId };
    }

    const detectedBranch = branchFlag ?? ('branch' in target ? target.branch : undefined) ?? readGitBranch(ctx.cwd) ?? undefined;

    const app = await ctx.openApp(config);
    let result: RecordCheckpointResult;
    try {
      result = await app.threads.record({
        source,
        summary,
        status,
        ...(nextStep === undefined ? {} : { nextStep }),
        ...target,
        ...(detectedBranch === undefined ? {} : { branch: detectedBranch }),
      });
    } catch (error) {
      if (error instanceof NotFoundError && threadId !== undefined) {
        throw new CliError(`thread "${threadId}" was not found.`, { cause: error });
      }
      if (error instanceof InvalidTransitionError && threadId !== undefined) {
        throw new CliError(`thread "${threadId}" is archived; log without --thread to start a new one.`, { cause: error });
      }
      throw error;
    } finally {
      await app.close();
    }
    ctx.io.stdout(formatConfirmation(result));
  },
};
