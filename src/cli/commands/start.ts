import { readGitBranch } from '../../core/git-branch.js';
import { shortId } from '../../core/views/time.js';
import { UsageError } from '../errors.js';
import { optionalText, resolveCliProject } from '../project.js';
import type { CommandHandler } from '../types.js';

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

    const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
    const target = await resolveCliProject(ctx, {
      ...(projectFlag === undefined ? {} : { flag: projectFlag }),
      ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
    });
    const branch = branchFlag ?? target.branch ?? readGitBranch(ctx.cwd) ?? undefined;

    const app = await ctx.openApp(config);
    try {
      const result = await app.threads.startThread({
        source: 'manual',
        title,
        project: target.project,
        ...(target.remoteUrl === undefined ? {} : { remoteUrl: target.remoteUrl }),
        ...(note === undefined ? {} : { note }),
        ...(nextStep === undefined ? {} : { nextStep }),
        ...(branch === undefined ? {} : { branch }),
      });
      ctx.io.stdout(`[${result.thread.projectId}] Started thread ${shortId(result.thread.id)}: ${result.thread.title}`);
    } finally {
      await app.close();
    }
  },
};
