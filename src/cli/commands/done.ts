import { displayTitle, shortId } from '../../core/index.js';
import { InvalidTransitionError, NotFoundError, normalizeProjectKey } from '../../storage/contracts.js';
import { CliError, UsageError } from '../errors.js';
import { optionalText, resolveCliBranch, resolveCliProject, withApp } from '../project.js';
import type { CommandHandler } from '../types.js';
import { renderDoneConfirmation } from '../ui/index.js';
import { themeForCommand } from './io.js';

export const DONE_HELP = [
  'Usage: worklog done ["<note>"] [options]',
  '       wl done ["<note>"] [options]',
  '',
  'Mark a thread as completed (defaults to the project active thread).',
  '',
  'Options:',
  '  -t, --thread <id>     Complete this thread instead of the active one',
  '  -p, --project <name>  Project (default: from Git, then defaultProject, then folder name)',
  '  -b, --branch <name>   Git branch metadata (default: auto-detected from .git/HEAD)',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

export const handler: CommandHandler = {
  help: DONE_HELP,
  options: {
    thread: { type: 'string', short: 't' },
    project: { type: 'string', short: 'p' },
    branch: { type: 'string', short: 'b' },
    db: { type: 'string' },
  },
  allowPositionals: true,

  async run(ctx, { values, positionals }) {
    const note = positionals.join(' ').trim() || undefined;
    const threadId = optionalText(values, 'thread');
    const projectFlag = optionalText(values, 'project');
    const branchFlag = optionalText(values, 'branch');
    const dbPath = optionalText(values, 'db');
    if (threadId !== undefined && projectFlag !== undefined) {
      throw new UsageError('--thread and --project cannot be used together.');
    }

    const result = await withApp(ctx, dbPath, async (app, config) => {
      if (threadId !== undefined) {
        const existing = await app.storage.getThreadById(threadId);
        if (existing === null) {
          throw new CliError(`thread "${threadId}" was not found.`);
        }
        const branch = resolveCliBranch(branchFlag, null, ctx.cwd);
        try {
          return await app.threads.record({
            source: 'manual',
            threadId,
            type: 'completed',
            status: 'completed',
            summary: note ?? `Completed: ${displayTitle(existing)}`,
            ...(branch === undefined ? {} : { branch }),
          });
        } catch (error) {
          if (error instanceof NotFoundError) {
            throw new CliError(`thread "${threadId}" was not found.`, { cause: error });
          }
          if (error instanceof InvalidTransitionError) {
            throw new CliError(`thread "${threadId}" is archived.`, { cause: error });
          }
          throw error;
        }
      }

      const target = await resolveCliProject(ctx, {
        ...(projectFlag === undefined ? {} : { flag: projectFlag }),
        ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
      });
      const branch = resolveCliBranch(branchFlag, target, ctx.cwd);
      const completed = await app.threads.completeActiveThread({
        source: 'manual',
        project: target.project,
        ...(target.remoteUrl === undefined ? {} : { remoteUrl: target.remoteUrl }),
        ...(note === undefined ? {} : { note }),
        ...(branch === undefined ? {} : { branch }),
      });
      if (completed === null) {
        const key = normalizeProjectKey(target.remoteUrl ?? target.project);
        throw new CliError(`No active thread for project "${key}".`);
      }
      return completed;
    });
    const theme = themeForCommand(ctx, 'done');
    ctx.io.stdout(
      theme.color
        ? renderDoneConfirmation(result, theme)
        : `[${result.thread.projectId}] Completed thread ${shortId(result.thread.id)}: ${displayTitle(result.thread)}`,
    );
  },
};
