import {
  clip,
  displayTitle,
  formatAge,
  formatDailyWindowLabel,
  formatTimestamp,
  shortId,
  singleLine,
  type DailyView,
  type ReadView,
  type RecapView,
  type StartThreadResult,
  type StatusView,
  type ThreadView,
} from '../../core/index.js';
import type { InitResult, WireStepResult } from '../../init/types.js';
import type { RecordCheckpointResult, Thread, ThreadStatus } from '../../storage/contracts.js';
import { brandHeader, dividerLine, padEndVisible, type Theme } from './theme.js';

const STATUS_COL_WIDTH = 14;
const TITLE_MAX = 80;
const NEXT_MAX = 180;
const HIGHLIGHT_MAX = 140;

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const formatStatusBadge = (
  status: ThreadStatus,
  stale: boolean,
  theme: Theme,
): string => {
  const dot = theme.glyphs.dot;
  if (status === 'blocked') {
    return theme.blocked(`${dot} BLOCKED`);
  }
  if (status === 'completed') {
    return theme.completed(`${dot} COMPLETED`);
  }
  if (stale) {
    return theme.stale(`${dot} STALE`);
  }
  return theme.inProgress(`${dot} IN PROGRESS`);
};

const formatProjectTitle = (name: string, id: string, theme: Theme): string => {
  const safeName = singleLine(name);
  return safeName === id
    ? theme.bold(safeName)
    : `${theme.bold(safeName)} ${theme.dim(`(${id})`)}`;
};

const metaSep = (theme: Theme): string => (theme.unicode ? ' · ' : ' | ');
const dashSep = (theme: Theme): string => (theme.unicode ? '—' : '--');

const formatThreadMeta = (
  thread: ThreadView,
  now: Date,
  theme: Theme,
  options: { readonly includeProject?: boolean; readonly timestamp?: string } = {},
): string => {
  const parts: string[] = [];
  if (options.includeProject === true) {
    parts.push(singleLine(thread.projectName));
  }
  if (thread.branch !== null) {
    parts.push(singleLine(thread.branch));
  }
  parts.push(shortId(thread.id));
  const age = `(${formatAge(options.timestamp ?? thread.updatedAt, now)} ago)`;
  const staleNote = thread.status === 'blocked' && thread.stale ? ` ${theme.stale('stale')}` : '';
  return `${theme.dim(`${parts.join(metaSep(theme))} ${age}`)}${staleNote}`;
};

const formatNextStepLine = (nextStep: string | null, indent: string, theme: Theme): string[] => {
  const trimmed = nextStep?.trim();
  if (trimmed === undefined || trimmed === '') {
    return [];
  }
  const clipped = theme.highlightRedacted(clip(trimmed, NEXT_MAX));
  return [`${indent}${theme.dim(`${theme.glyphs.branch} Next:`)} ${clipped}`];
};

const formatOpenThreadRows = (
  thread: ThreadView,
  now: Date,
  theme: Theme,
  nextIndent: string,
  includeProject: boolean,
): string[] => {
  const pointer = thread.active ? `${theme.accent(theme.glyphs.pointer)} ` : '  ';
  const statusCell = padEndVisible(formatStatusBadge(thread.status, thread.stale, theme), STATUS_COL_WIDTH);
  const title = theme.highlightRedacted(clip(thread.title, TITLE_MAX));
  const meta = formatThreadMeta(thread, now, theme, { includeProject });
  return [
    `${pointer}${statusCell}  ${title}  ${meta}`,
    ...formatNextStepLine(thread.nextStep, nextIndent, theme),
  ];
};

/** Renders `wl status` (and bare `wl`) for interactive TTY sessions with aligned status columns. */
export const renderStatusStyled = (view: StatusView, now: Date, theme: Theme): string => {
  const sep = ` ${theme.glyphs.bullet} `;
  const tallyParts = [
    plural(view.projects.length, 'project'),
    ...(view.totals.blocked > 0 ? [`${view.totals.blocked} blocked`] : []),
    ...(view.totals.stale > 0 ? [`${view.totals.stale} stale`] : []),
  ];
  const header = `${brandHeader(theme, 'status')}  ${theme.dim(`(${tallyParts.join(sep)})`)}`;

  if (view.projects.length === 0) {
    const scope = view.projectId === null ? '' : ` for ${view.projectId}`;
    return [
      header,
      '',
      theme.dim(`No active threads${scope}. Start one with: wl start "<title>"`),
    ].join('\n');
  }

  const nextIndent = ' '.repeat(2 + STATUS_COL_WIDTH + 2);
  const sections = view.projects.map((project) => {
    const rows = project.threads.flatMap((thread) =>
      formatOpenThreadRows(thread, now, theme, nextIndent, false),
    );
    return [formatProjectTitle(project.projectName, project.projectId, theme), ...rows].join('\n');
  });

  return [header, '', ...sections.flatMap((section, idx) => (idx === 0 ? [section] : ['', section]))].join('\n');
};

/** Renders standup-focused `wl daily` for interactive TTY sessions. */
export const renderDailyStyled = (view: DailyView, now: Date, theme: Theme): string => {
  const sep = ` ${theme.glyphs.bullet} `;
  const header = `${brandHeader(theme, 'daily')}  ${theme.dim(`(${formatDailyWindowLabel(view)})`)}`;
  const tally = theme.dim(
    [
      `${view.totals.completed} done`,
      `${view.totals.inProgress} in progress`,
      `${view.totals.blocked} blocked`,
    ].join(sep),
  );

  if (view.totals.completed === 0 && view.totals.inProgress === 0 && view.totals.blocked === 0) {
    const scope = view.projectId === null ? '' : ` for ${view.projectId}`;
    return [
      header,
      tally,
      '',
      theme.dim(`No recent activity or blockers${scope}. Start one with: wl start "<title>"`),
    ].join('\n');
  }

  const dividerWidth = Math.min(48, Math.max(20, theme.columns - 14));
  const nextIndent = ' '.repeat(2 + STATUS_COL_WIDTH + 2);
  const sections: string[] = [];

  if (view.completed.length > 0) {
    const rows = view.completed.flatMap((thread) => {
      const title = theme.highlightRedacted(clip(thread.title, TITLE_MAX));
      const meta = formatThreadMeta(thread, now, theme, {
        includeProject: true,
        timestamp: thread.completedAt ?? thread.updatedAt,
      });
      const summary = thread.summary?.trim();
      return [
        `  ${theme.success(theme.glyphs.check)} ${title}  ${meta}`,
        ...(summary === undefined || summary === ''
          ? []
          : [`    ${theme.dim(theme.highlightRedacted(clip(singleLine(summary), HIGHLIGHT_MAX)))}`]),
      ];
    });
    sections.push([`${theme.completed('Done')} ${dividerLine(theme, Math.max(8, dividerWidth - 5))}`, ...rows].join('\n'));
  }

  if (view.inProgress.length > 0) {
    const rows = view.inProgress.flatMap((thread) => formatOpenThreadRows(thread, now, theme, nextIndent, true));
    sections.push([`${theme.accent('In progress')} ${dividerLine(theme, Math.max(8, dividerWidth - 12))}`, ...rows].join('\n'));
  }

  if (view.blocked.length > 0) {
    const rows = view.blocked.flatMap((thread) => formatOpenThreadRows(thread, now, theme, nextIndent, true));
    sections.push([`${theme.blocked('Blocked')} ${dividerLine(theme, Math.max(8, dividerWidth - 8))}`, ...rows].join('\n'));
  }

  return [header, tally, '', ...sections.flatMap((section, idx) => (idx === 0 ? [section] : ['', section]))].join('\n');
};

/** Renders `wl read` for interactive TTY sessions. */
export const renderReadStyled = (
  view: ReadView,
  theme: Theme,
  options: { readonly fullIds?: boolean } = {},
): string => {
  const scopeParts = [
    plural(view.threads.length, 'thread'),
    ...(view.projectId === null ? [] : [view.projectId]),
  ];
  const header = `${brandHeader(theme, 'read')}  ${theme.dim(`(${scopeParts.join(` ${theme.glyphs.bullet} `)})`)}`;

  if (view.threads.length === 0) {
    const scope = view.projectId === null ? '' : ` for ${view.projectId}`;
    return [
      header,
      '',
      theme.dim(`No matching threads${scope}. Start one with: wl start "<title>"`),
    ].join('\n');
  }

  const nextIndent = ' '.repeat(2 + STATUS_COL_WIDTH + 2);
  const rows = view.threads.flatMap((thread) => {
    const pointer = thread.active ? `${theme.accent(theme.glyphs.pointer)} ` : '  ';
    const statusCell = padEndVisible(formatStatusBadge(thread.status, thread.stale, theme), STATUS_COL_WIDTH);
    const title = theme.highlightRedacted(clip(thread.title, TITLE_MAX));
    const displayId = options.fullIds === true ? thread.id : shortId(thread.id);
    const metaParts = [
      singleLine(thread.projectName),
      ...(thread.branch === null ? [] : [singleLine(thread.branch)]),
      formatTimestamp(thread.updatedAt),
      displayId,
      ...(thread.archived ? ['archived'] : []),
    ];
    return [
      `${pointer}${statusCell}  ${title}  ${theme.dim(metaParts.join(metaSep(theme)))}`,
      ...formatNextStepLine(thread.nextStep, nextIndent, theme),
    ];
  });

  const footer = view.truncated ? ['', theme.dim('More threads match; raise --limit to see them.')] : [];
  return [header, '', ...rows, ...footer].join('\n');
};

/** Renders `wl recap` for interactive TTY sessions with tally strip and thin dividers. */
export const renderRecapStyled = (view: RecapView, theme: Theme): string => {
  const sep = ` ${theme.glyphs.bullet} `;
  const windowLabel = `last ${plural(view.days, 'day')}`;
  const header = `${brandHeader(theme, 'recap')}  ${theme.dim(`(${windowLabel})`)}`;
  const tally = theme.dim(
    [
      `${view.totals.completed} completed`,
      `${view.totals.inProgress} active`,
      `${view.totals.blocked} blocked`,
    ].join(sep),
  );

  if (view.projects.length === 0) {
    const scope = view.projectId === null ? '' : ` for ${view.projectId}`;
    return [
      header,
      tally,
      '',
      theme.dim(`No activity in the ${windowLabel}${scope}. Start one with: wl start "<title>"`),
    ].join('\n');
  }

  const dividerWidth = Math.min(48, Math.max(20, theme.columns - 14));
  const nextIndent = ' '.repeat(2 + STATUS_COL_WIDTH + 2);
  const sections = view.projects.map((project) => {
    const lines: string[] = [formatProjectTitle(project.projectName, project.projectId, theme)];

    if (project.completed.length > 0) {
      const label = theme.completed('Completed');
      lines.push(`  ${label} ${dividerLine(theme, Math.max(8, dividerWidth - 10))}`);
      for (const thread of project.completed) {
        const title = theme.highlightRedacted(clip(thread.title, TITLE_MAX));
        const metaParts = [
          shortId(thread.id),
          ...(thread.branch === null ? [] : [singleLine(thread.branch)]),
          plural(thread.checkpointCount, 'checkpoint'),
        ];
        lines.push(`  ${theme.success(theme.glyphs.check)} ${title}  ${theme.dim(metaParts.join(metaSep(theme)))}`);
        if (thread.highlights.length > 0) {
          const highlights = theme.highlightRedacted(
            clip(thread.highlights.map(singleLine).join('; '), HIGHLIGHT_MAX),
          );
          lines.push(`    ${theme.dim(highlights)}`);
        }
      }
    }

    if (project.active.length > 0) {
      const label = theme.accent('Active');
      lines.push(`  ${label} ${dividerLine(theme, Math.max(8, dividerWidth - 7))}`);
      for (const thread of project.active) {
        const pointer = thread.active ? `${theme.accent(theme.glyphs.pointer)} ` : '  ';
        const statusCell = padEndVisible(formatStatusBadge(thread.status, thread.stale, theme), STATUS_COL_WIDTH);
        const title = theme.highlightRedacted(clip(thread.title, TITLE_MAX));
        const metaParts = [
          shortId(thread.id),
          ...(thread.branch === null ? [] : [singleLine(thread.branch)]),
          plural(thread.checkpointCount, 'checkpoint'),
        ];
        lines.push(`${pointer}${statusCell}  ${title}  ${theme.dim(metaParts.join(metaSep(theme)))}`);
        lines.push(...formatNextStepLine(thread.nextStep, nextIndent, theme));
      }
    }

    return lines.join('\n');
  });

  return [header, tally, '', ...sections.flatMap((section, idx) => (idx === 0 ? [section] : ['', section]))].join('\n');
};

const tintHandoffStatusLine = (line: string, theme: Theme): string => {
  return line
    .replace(/^- Status:/, (label) => theme.dim(label))
    .replace(/\bblocked\b/, (word) => theme.blocked(word))
    .replace(/\bin_progress\b/, (word) => theme.inProgress(word))
    .replace(/\bcompleted\b/, (word) => theme.completed(word))
    .replace(/\[STALE\]/, (tag) => theme.stale(tag))
    .replace(/\[active\]/, (tag) => theme.accent(tag))
    .replace(/\[archived\]/, (tag) => theme.dim(tag));
};

/** Subtly tints `wl handoff` Markdown in TTY mode without adding a single character or line. */
export const renderHandoffStyled = (markdown: string, theme: Theme): string => {
  if (!theme.color) {
    return markdown;
  }
  const hasTrailingNewline = markdown.endsWith('\n');
  const rawLines = (hasTrailingNewline ? markdown.slice(0, -1) : markdown).split('\n');
  const styledLines = rawLines.map((line) => {
    if (line.startsWith('## ')) {
      return theme.accentBold(theme.highlightRedacted(line));
    }
    if (line.startsWith('### ')) {
      return theme.bold(line);
    }
    if (line.startsWith('- Status:')) {
      return tintHandoffStatusLine(line, theme);
    }
    if (line.startsWith('- Thread:') || line.startsWith('- Project:') || line.startsWith('- Branch:')) {
      const colonIdx = line.indexOf(':');
      const label = line.slice(0, colonIdx + 1);
      const rest = line.slice(colonIdx + 1);
      return `${theme.dim(label)}${theme.highlightRedacted(rest)}`;
    }
    if (line.startsWith('_') && line.endsWith('_')) {
      return theme.dim(line);
    }
    if (
      line.startsWith('Resume from the next step above;')
      || line.startsWith('Review the latest summary above')
      || line.startsWith('No active WorkLog threads to hand off.')
    ) {
      return theme.dim(line);
    }
    return theme.highlightRedacted(line);
  });
  return `${styledLines.join('\n')}${hasTrailingNewline ? '\n' : ''}`;
};

const formatInitStepStyled = (step: WireStepResult, theme: Theme): string => {
  const g = theme.glyphs;
  const dash = dashSep(theme);
  if (step.status === 'wired') {
    return `  ${theme.success(g.check)} ${step.target}`;
  }
  if (step.status === 'already_configured') {
    return `  ${theme.success(g.check)} ${step.target} ${theme.dim('(already configured)')}`;
  }
  if (step.status === 'removed') {
    return `  ${theme.dim(`${g.divider} ${step.target}`)}`;
  }
  if (step.status === 'warning') {
    return `  ${theme.warning('!')} ${theme.warning(step.target)} ${theme.dim(dash)} ${step.detail}`;
  }
  return `  ${theme.dim(`${g.divider} ${step.target} ${dash} ${step.detail}`)}`;
};

/** Renders `wl init` for interactive TTY sessions with aligned checkmarks and muted footer. */
export const renderInitStyled = (
  result: InitResult,
  durationMs: number | undefined,
  theme: Theme,
): string => {
  if (result.prompt !== undefined) {
    return result.prompt;
  }

  const subtitle = result.cancelled
    ? 'init (cancelled)'
    : result.dryRun
      ? 'init (dry-run)'
      : 'init';
  const lines = [
    brandHeader(theme, subtitle),
    '',
    ...result.steps.map((step) => formatInitStepStyled(step, theme)),
  ];

  const sep = ` ${theme.glyphs.bullet} `;
  const dash = dashSep(theme);
  if (result.cancelled) {
    lines.push('', theme.dim(`Cancelled ${dash} no files written.`));
  } else if (result.dryRun) {
    lines.push('', theme.dim(`Dry-run ${dash} no files written.`));
  } else {
    const timing = durationMs === undefined ? 'Done' : `Done in ${Math.max(1, Math.round(durationMs))}ms`;
    lines.push(
      '',
      theme.dim(`${timing}${sep}Local SQLite${sep}Zero API keys`),
      `${theme.accent('Next:')} wl start "my task"`,
    );
  }

  return lines.join('\n');
};

/** Renders one-line confirmation for `wl start`. */
export const renderStartConfirmation = (result: StartThreadResult, theme: Theme): string => {
  const title = theme.highlightRedacted(displayTitle(result.thread));
  return `${theme.success(theme.glyphs.check)} ${theme.bold(result.thread.projectId)} ${theme.dim(metaSep(theme).trim())} ${theme.accent('Started:')} ${title} ${theme.dim(`(${shortId(result.thread.id)})`)}`;
};

/** Renders one-line confirmation for `wl use <query>` or picker selection. */
export const renderUseConfirmation = (projectId: string, thread: Thread, theme: Theme): string => {
  const title = theme.highlightRedacted(displayTitle(thread));
  return `${theme.success(theme.glyphs.check)} ${theme.bold(projectId)} ${theme.dim(metaSep(theme).trim())} ${theme.accent('Active:')} ${title} ${theme.dim(`(${shortId(thread.id)})`)}`;
};

/** Renders open thread list for `wl use` when styled output is active without interactive picker. */
export const renderUseListStyled = (
  threads: readonly Thread[],
  activeThreadId: string | null,
  projectId: string,
  theme: Theme,
): string => {
  if (threads.length === 0) {
    return theme.dim(`No open threads for ${projectId}. Start one with: wl start "<title>"`);
  }
  const rows = threads.map((thread) => {
    const isActive = thread.id === activeThreadId;
    const pointer = isActive ? theme.accent(theme.glyphs.pointer) : ' ';
    const status = padEndVisible(formatStatusBadge(thread.status, false, theme), STATUS_COL_WIDTH);
    const title = theme.highlightRedacted(displayTitle(thread));
    const meta = theme.dim([shortId(thread.id), ...(thread.latestBranch ? [thread.latestBranch] : [])].join(metaSep(theme)));
    return `${pointer} ${status}  ${title}  ${meta}`;
  });
  return [theme.bold(projectId), ...rows].join('\n');
};

/** Renders one-line confirmation for `wl done`. */
export const renderDoneConfirmation = (result: RecordCheckpointResult, theme: Theme): string => {
  const title = theme.highlightRedacted(displayTitle(result.thread));
  return `${theme.success(theme.glyphs.check)} ${theme.bold(result.thread.projectId)} ${theme.dim(metaSep(theme).trim())} ${theme.completed('Completed:')} ${title} ${theme.dim(`(${shortId(result.thread.id)})`)}`;
};

/** Renders one-line confirmation for `wl "<note>"` / `worklog add`. */
export const renderAddConfirmation = (
  result: RecordCheckpointResult,
  preview: string,
  theme: Theme,
): string => {
  const sep = theme.dim(metaSep(theme).trim());
  const statusTag = result.thread.status === 'blocked'
    ? theme.blocked('blocked')
    : result.thread.status === 'completed'
      ? theme.completed('completed')
      : theme.inProgress('in_progress');
  const suffix = result.threadCreated
    ? ` ${theme.dim('(new thread)')}`
    : result.reopened
      ? ` ${theme.dim('(reopened)')}`
      : '';
  const safePreview = theme.highlightRedacted(preview);
  return `${theme.success(theme.glyphs.check)} ${theme.bold(result.thread.projectId)} ${sep} ${statusTag} ${sep} ${safePreview}${suffix}`;
};

/** Renders a subtle one-line branch-drift hint after `wl add` confirmation. */
export const renderBranchDriftHint = (
  currentBranch: string,
  threadLabel: string,
  theme: Theme,
): string => {
  const body = `branch "${singleLine(currentBranch)}" is new to thread "${singleLine(threadLabel)}". New task? Run: wl start "<title>"`;
  return `${theme.stale('Hint:')} ${theme.dim(body)}`;
};
