import { displayTitle, shortId } from '../../core/index.js';
import type { Thread } from '../../storage/contracts.js';
import { UsageError } from '../errors.js';
import { optionalText, resolveCliProject, withApp } from '../project.js';
import type { CommandHandler } from '../types.js';
import { pickThread, renderUseConfirmation, renderUseListStyled } from '../ui/index.js';
import { canPromptInContext, themeForCommand } from './io.js';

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
  return `${marker} ${shortId(thread.id)} [${thread.status}] ${displayTitle(thread)}`;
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

    await withApp(ctx, dbPath, async (app, config) => {
      const target = await resolveCliProject(ctx, {
        ...(projectFlag === undefined ? {} : { flag: projectFlag }),
        ...(config.defaultProject === undefined ? {} : { defaultProject: config.defaultProject }),
      });

      const theme = themeForCommand(ctx, 'use');

      if (query === '') {
        const listed = await app.threads.listOpenThreads({
          project: target.project,
          ...(target.remoteUrl === undefined ? {} : { remoteUrl: target.remoteUrl }),
        });
        if (listed === null || listed.threads.length === 0) {
          const projectId = listed?.project.id ?? target.project;
          ctx.io.stdout(
            theme.color
              ? theme.dim(`No open threads for ${projectId}. Start one with: wl start "<title>"`)
              : `No open threads for project "${projectId}". Start one with: wl start "<title>"`,
          );
          return;
        }

        if (canPromptInContext(ctx, 'use')) {
          const selected = await pickThread(listed.threads, listed.activeThreadId, theme, ctx.pickerIo);
          if (selected === null) {
            return;
          }
          const switched = await app.threads.switchThread({
            query: selected.id,
            project: target.project,
            ...(target.remoteUrl === undefined ? {} : { remoteUrl: target.remoteUrl }),
          });
          if (switched.kind === 'switched') {
            ctx.io.stdout(
              theme.color
                ? renderUseConfirmation(switched.project.id, switched.thread, theme)
                : `[${switched.project.id}] Active thread -> ${shortId(switched.thread.id)}: ${displayTitle(switched.thread)}`,
            );
          }
          return;
        }

        if (theme.color) {
          ctx.io.stdout(renderUseListStyled(listed.threads, listed.activeThreadId, listed.project.id, theme));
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
        ctx.io.stdout(
          theme.color
            ? renderUseConfirmation(switched.project.id, switched.thread, theme)
            : `[${switched.project.id}] Active thread -> ${shortId(switched.thread.id)}: ${displayTitle(switched.thread)}`,
        );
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
    });
  },
};
