import { displayTitle } from '../../core/index.js';
import { UsageError } from '../errors.js';
import { optionalText, resolveCliBranch, resolveCliProject, withApp } from '../project.js';
import type { CommandHandler } from '../types.js';
import { renderStartConfirmation } from '../ui/index.js';
import { themeForCommand } from './io.js';

export const START_HELP = [
  'Usage: worklog start "<title>" [options]',
  '       wl start "<title>" [options]',
  '',
  'Create a new in-progress thread and set it as the active thread for this project.',
  '',
  'Options:',
  '  -p, --project <name>  Project (default: from Git, then defaultProject, then folder name)',
  '  -n, --note <text>     Optional initial checkpoint note',
  '      --next <text>     Optional initial next step',
  '  -b, --branch <name>   Git branch metadata (default: auto-detected from .git/HEAD)',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

export const handler: CommandHandler = {
  help: START_HELP,
  options: {
    project: { type: 'string', short: 'p' },
    note: { type: 'string', short: 'n' },
    next: { type: 'string' },
    branch: { type: 'string', short: 'b' },
    db: { type: 'string' },
  },
  allowPositionals: true,

  async run(ctx, { values, positionals }) {
    const title = positionals.join(' ').trim();
    if (title === '') {
      throw new UsageError('A thread title is required: wl start "<title>"');
    }
    const projectFlag = optionalText(values, 'project');
    const note = optionalText(values, 'note');
    const nextStep = optionalText(values, 'next');
    const branchFlag = optionalText(values, 'branch');
    const dbPath = optionalText(values, 'db');

    const result = await withApp(ctx, dbPath, async (app, config) => {
      const target = await resolveCliProject(ctx, {
        ...(projectFlag === undefined ? {} : { flag: projectFlag }),
        ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
      });
      const branch = resolveCliBranch(branchFlag, target, ctx.cwd);
      return app.threads.startThread({
        source: 'manual',
        title,
        project: target.project,
        ...(target.remoteUrl === undefined ? {} : { remoteUrl: target.remoteUrl }),
        ...(note === undefined ? {} : { note }),
        ...(nextStep === undefined ? {} : { nextStep }),
        ...(branch === undefined ? {} : { branch }),
      });
    });
    const theme = themeForCommand(ctx, 'start');
    ctx.io.stdout(
      theme.color
        ? renderStartConfirmation(result, theme)
        : `[${result.thread.projectId}] Started thread ${result.thread.id}: ${displayTitle(result.thread)}`,
    );
  },
};
