import { InvalidTransitionError, NotFoundError, ValidationError } from '../../storage/errors.js';
import { normalizeProjectKey } from '../../storage/project-key.js';
import type { RecordCheckpointResult } from '../../storage/types.js';
import { isThreadStatus } from '../../storage/validation.js';
import { CliError, UsageError } from '../errors.js';
import { readGitInfo, resolveProject, type ResolvedProject } from '../project.js';
import type { CommandHandler, ParsedArgs } from '../types.js';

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
  '      --db <path>        Database path for this run',
  '  -h, --help             Show this help',
  '',
  'Use "wl -- <note>" when the note starts with a command name or a dash.',
].join('\n');

const optionalText = (values: ParsedArgs['values'], name: string): string | undefined => {
  const value = values[name];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    throw new UsageError(`--${name} cannot be empty.`);
  }
  return trimmed;
};

const isNormalizable = (raw: string): boolean => {
  try {
    normalizeProjectKey(raw);
    return true;
  } catch (error) {
    if (error instanceof ValidationError) {
      return false;
    }
    throw error;
  }
};

/** Drops an unusable remote, then checks the project name can become a key. */
const checkProject = (resolved: ResolvedProject): ResolvedProject => {
  const { remoteUrl, ...withoutRemote } = resolved;
  const usable: ResolvedProject = remoteUrl !== undefined && isNormalizable(remoteUrl) ? resolved : withoutRemote;
  if (usable.remoteUrl === undefined && !isNormalizable(usable.project)) {
    throw new UsageError(resolved.source === 'flag'
      ? '--project must contain at least one ASCII letter or digit.'
      : 'Could not derive a project name here; pass --project <name>.');
  }
  return usable;
};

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
    const nextStep = optionalText(values, 'next');
    const threadId = optionalText(values, 'thread');
    const projectFlag = optionalText(values, 'project');
    const dbPath = optionalText(values, 'db');
    if (threadId !== undefined && projectFlag !== undefined) {
      throw new UsageError('--thread and --project cannot be used together.');
    }

    const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
    let target: { threadId: string } | Omit<ResolvedProject, 'source'>;
    if (threadId === undefined) {
      const gitInfo = projectFlag === undefined ? await readGitInfo(ctx.cwd, ctx.env) : {};
      const { source: _source, ...project } = checkProject(resolveProject({
        ...(projectFlag === undefined ? {} : { flag: projectFlag }),
        git: gitInfo,
        ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
        cwd: ctx.cwd,
      }));
      target = project;
    } else {
      target = { threadId };
    }

    const app = await ctx.openApp(config);
    let result: RecordCheckpointResult;
    try {
      result = await app.threads.record({
        source: 'manual',
        summary,
        status,
        ...(nextStep === undefined ? {} : { nextStep }),
        ...target,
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
