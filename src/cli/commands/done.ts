import { displayTitle } from '../../core/thread-service.js';
import { shortId } from '../../core/views/time.js';
import { normalizeProjectKey } from '../../storage/project-key.js';
import { CliError } from '../errors.js';
import { optionalText, resolveCliBranch, resolveCliProject, withApp } from '../project.js';
import type { CommandHandler } from '../types.js';

export const DONE_HELP = [
  'Usage: worklog done ["<note>"] [options]',
  '       wl done ["<note>"] [options]',
  '',
  'Mark the project active thread as completed and clear the active pointer.',
  '',
  'Options:',
  '  -p, --project <name>  Project (default: from Git, then defaultProject, then folder name)',
  '  -b, --branch <name>   Git branch metadata (default: auto-detected from .git/HEAD)',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

export const handler: CommandHandler = {
  help: DONE_HELP,
  options: {
    project: { type: 'string', short: 'p' },
    branch: { type: 'string', short: 'b' },
    db: { type: 'string' },
  },
  allowPositionals: true,

  async run(ctx, { values, positionals }) {
    const note = positionals.join(' ').trim() || undefined;
    const projectFlag = optionalText(values, 'project');
    const branchFlag = optionalText(values, 'branch');
    const dbPath = optionalText(values, 'db');

    const result = await withApp(ctx, dbPath, async (app, config) => {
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
    ctx.io.stdout(`[${result.thread.projectId}] Completed thread ${shortId(result.thread.id)}: ${displayTitle(result.thread)}`);
  },
};
