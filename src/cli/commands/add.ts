import { singleLine } from '../../core/index.js';
import {
  InvalidTransitionError,
  NotFoundError,
  isCheckpointSource,
  isThreadStatus,
} from '../../storage/contracts.js';
import type { RecordCheckpointResult } from '../../storage/contracts.js';
import { CliError, UsageError } from '../errors.js';
import { optionalText, resolveCliBranch, resolveCliProject, withApp } from '../project.js';
import type { CommandHandler } from '../types.js';
import { renderAddConfirmation } from '../ui/index.js';
import { themeForCommand } from './io.js';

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

    const result = await withApp(ctx, dbPath, async (app, config) => {
      const resolved = threadId === undefined
        ? await resolveCliProject(ctx, {
            ...(projectFlag === undefined ? {} : { flag: projectFlag }),
            ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
          })
        : null;
      const branch = resolveCliBranch(branchFlag, resolved, ctx.cwd);
      const target = resolved === null
        ? { threadId: threadId! }
        : {
            project: resolved.project,
            ...(resolved.remoteUrl === undefined ? {} : { remoteUrl: resolved.remoteUrl }),
          };

      try {
        return await app.threads.record({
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
    });
    const theme = themeForCommand(ctx, 'add');
    ctx.io.stdout(
      theme.color
        ? renderAddConfirmation(result, summarizePreview(result.checkpoint.summary), theme)
        : formatConfirmation(result),
    );
  },
};
