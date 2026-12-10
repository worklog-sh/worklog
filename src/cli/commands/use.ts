import { shortId } from '../../core/views/time.js';
import type { Thread } from '../../storage/types.js';
import { UsageError } from '../errors.js';
import { optionalText, resolveCliProject } from '../project.js';
import type { CommandHandler } from '../types.js';

export const USE_HELP = [
  'Usage: worklog use [<query>] [options]',
  '       wl use [<query>] [options]',
  '',
  'List open threads for this project, or switch the active thread by ID prefix or title.',
  '',
  'Options:',
  '  -p, --project <name>  Project (default: from Git, then defaultProject, then folder name)',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

const formatThreadLine = (thread: Thread, activeId: string | null): string => {
  const marker = thread.id === activeId ? '*' : ' ';
  return `${marker} ${shortId(thread.id)} [${thread.status}] ${thread.title}`;
};

const formatCandidates = (candidates: readonly Thread[], activeId: string | null): string => {
  return candidates.map((thread) => `  ${formatThreadLine(thread, activeId)}`).join('\n');
};

export const handler: CommandHandler = {
  help: USE_HELP,
  options: {
    project: { type: 'string', short: 'p' },
    db: { type: 'string' },
  },
  allowPositionals: true,

  async run(ctx, { values, positionals }) {
    const query = positionals.join(' ').trim();
    const projectFlag = optionalText(values, 'project');
    const dbPath = optionalText(values, 'db');

    const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
    const target = await resolveCliProject(ctx, {
      ...(projectFlag === undefined ? {} : { flag: projectFlag }),
      ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
    });

    const app = await ctx.openApp(config);
    try {
      if (query === '') {
        const listed = await app.threads.listOpenThreads({
          project: target.project,
          ...(target.remoteUrl === undefined ? {} : { remoteUrl: target.remoteUrl }),
        });
        if (listed === null || listed.threads.length === 0) {
          ctx.io.stdout(`No open threads for project "${listed?.project.id ?? target.project}". Start one with: wl start "<title>"`);
          return;
        }
        const lines = listed.threads.map((thread) => formatThreadLine(thread, listed.activeThreadId));
        ctx.io.stdout(lines.join('\n'));
        return;
      }

      const switched = await app.threads.switchThread({
        query,
        project: target.project,
        ...(target.remoteUrl === undefined ? {} : { remoteUrl: target.remoteUrl }),
      });

      if (switched.kind === 'switched') {
        ctx.io.stdout(`[${switched.project.id}] Active thread -> ${shortId(switched.thread.id)}: ${switched.thread.title}`);
        return;
      }

      if (switched.kind === 'ambiguous') {
        throw new UsageError(
          `Multiple open threads match in project "${switched.project.id}":\n${formatCandidates(switched.candidates, switched.project.activeThreadId)}`,
        );
      }

      const projectLabel = switched.project?.id ?? target.project;
      const hint = switched.candidates.length === 0
        ? 'No open threads exist. Start one with: wl start "<title>"'
        : `Open threads:\n${formatCandidates(switched.candidates, switched.project?.activeThreadId ?? null)}`;
      throw new UsageError(`No open thread matched in project "${projectLabel}". ${hint}`);
    } finally {
      await app.close();
    }
  },
};
