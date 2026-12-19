import { clip, singleLine } from './budget.js';
import { formatAge, formatTimestamp, shortId } from './time.js';
import type { DailyView, HandoffView, ReadView, RecapView, StatusView, ThreadView } from './types.js';

const READ_TEXT_MAX = 160;
const DAILY_TEXT_MAX = 200;

export const NO_SUMMARY = '(no summary)';

const STATUS_LABEL: Record<ThreadView['status'], string> = {
  blocked: 'BLOCKED',
  in_progress: 'IN PROGRESS',
  completed: 'COMPLETED',
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const lines = (parts: readonly string[]): string => `${parts.join('\n')}\n`;

const textOr = (text: string | null, fallback: string, max: number): string => {
  const clipped = text === null ? '' : clip(text, max);
  return clipped === '' ? fallback : clipped;
};

const projectLabel = (name: string, id: string): string => {
  const safeName = singleLine(name);
  return safeName === id ? safeName : `${safeName} (\`${id}\`)`;
};

export type RenderReadMarkdownOptions = {
  readonly fullIds?: boolean;
};

export const renderReadMarkdown = (view: ReadView, options: RenderReadMarkdownOptions = {}): string => {
  const scope = [
    `status: ${view.statuses.join(',')}`,
    ...(view.projectId === null ? [] : [`project: ${view.projectId}`]),
  ];
  if (view.threads.length === 0) {
    return lines([`No threads match (${scope.join(', ')}).`]);
  }

  const body = view.threads.flatMap((thread) => {
    const flags = [
      `[${thread.status}]`,
      ...(thread.stale ? ['[STALE]'] : []),
      ...(thread.archived ? ['[archived]'] : []),
    ].join(' ');
    const nextStep = thread.nextStep?.trim();
    const active = thread.active ? '* ' : '';
    const branch = thread.branch === null ? '' : ` · ${singleLine(thread.branch)}`;
    const displayId = options.fullIds === true ? thread.id : shortId(thread.id);
    return [
      `- ${active}${flags} ${singleLine(thread.projectName)} · ${clip(thread.title, 80)}${branch} · ${formatTimestamp(thread.updatedAt)} · ${displayId}`,
      `  summary: ${textOr(thread.summary, NO_SUMMARY, READ_TEXT_MAX)}`,
      ...(nextStep === undefined || nextStep === '' ? [] : [`  next: ${clip(nextStep, READ_TEXT_MAX)}`]),
    ];
  });
  return lines([
    `# WorkLog read · ${plural(view.threads.length, 'thread')} · ${scope.join(' · ')}`,
    ...body,
    ...(view.truncated ? ['_More threads match; raise --limit._'] : []),
  ]);
};

export const renderStatusMarkdown = (view: StatusView, now: Date): string => {
  if (view.projects.length === 0) {
    return lines([
      view.projectId === null
        ? 'No active threads. Log one with: wl "<note>"'
        : `No active threads for project ${view.projectId}. Log one with: wl "<note>"`,
    ]);
  }

  const { blocked, inProgress, stale } = view.totals;
  const body = view.projects.flatMap((project) => [
    `## ${projectLabel(project.projectName, project.projectId)}`,
    ...project.threads.flatMap((thread) => {
      const nextStep = thread.nextStep?.trim();
      return [
        `- ${thread.active ? '* ' : ''}[${STATUS_LABEL[thread.status]}]${thread.stale ? ' [STALE]' : ''} ${clip(thread.title, 80)} (${shortId(thread.id)})${thread.branch === null ? '' : ` · ${singleLine(thread.branch)}`} · updated ${formatTimestamp(thread.updatedAt)} (${formatAge(thread.updatedAt, now)})`,
        `  Summary: ${textOr(thread.summary, NO_SUMMARY, DAILY_TEXT_MAX)}`,
        ...(nextStep === undefined || nextStep === '' ? [] : [`  Next: ${clip(nextStep, DAILY_TEXT_MAX)}`]),
      ];
    }),
  ]);
  return lines([
    `# WorkLog status · ${view.generatedAt.slice(0, 10)} · ${blocked} blocked · ${inProgress} in progress · ${stale} stale`,
    ...body,
  ]);
};

const formatDailyWindowLabel = (view: DailyView): string => {
  return view.windowMode === 'days' && view.days !== null
    ? `last ${plural(view.days, 'day')}`
    : `since ${view.since.slice(0, 10)}`;
};

const formatDailyOpenThread = (thread: ThreadView, now: Date): string[] => {
  const nextStep = thread.nextStep?.trim();
  const branch = thread.branch === null ? '' : ` · ${singleLine(thread.branch)}`;
  return [
    `- ${thread.active ? '* ' : ''}[${STATUS_LABEL[thread.status]}]${thread.stale ? ' [STALE]' : ''} ${singleLine(thread.projectName)} · ${clip(thread.title, 80)} (${shortId(thread.id)})${branch} · updated ${formatTimestamp(thread.updatedAt)} (${formatAge(thread.updatedAt, now)})`,
    `  Summary: ${textOr(thread.summary, NO_SUMMARY, DAILY_TEXT_MAX)}`,
    ...(nextStep === undefined || nextStep === '' ? [] : [`  Next: ${clip(nextStep, DAILY_TEXT_MAX)}`]),
  ];
};

export const renderDailyMarkdown = (view: DailyView, now: Date): string => {
  const { completed, inProgress, blocked } = view.totals;
  if (completed === 0 && inProgress === 0 && blocked === 0) {
    return lines([
      view.projectId === null
        ? 'No recent activity or blockers. Start one with: wl start "<title>"'
        : `No recent activity or blockers for project ${view.projectId}. Start one with: wl start "<title>"`,
    ]);
  }

  const sections: string[] = [];
  if (view.completed.length > 0) {
    sections.push(
      '## Done',
      ...view.completed.flatMap((thread) => {
        const doneAt = thread.completedAt ?? thread.updatedAt;
        const branch = thread.branch === null ? '' : ` · ${singleLine(thread.branch)}`;
        return [
          `- [COMPLETED] ${singleLine(thread.projectName)} · ${clip(thread.title, 80)} (${shortId(thread.id)})${branch} · completed ${formatTimestamp(doneAt)} (${formatAge(doneAt, now)})`,
          `  Summary: ${textOr(thread.summary, NO_SUMMARY, DAILY_TEXT_MAX)}`,
        ];
      }),
    );
  }
  if (view.inProgress.length > 0) {
    sections.push('## In progress', ...view.inProgress.flatMap((thread) => formatDailyOpenThread(thread, now)));
  }
  if (view.blocked.length > 0) {
    sections.push('## Blocked', ...view.blocked.flatMap((thread) => formatDailyOpenThread(thread, now)));
  }

  return lines([
    `# Daily standup · ${view.generatedAt.slice(0, 10)} · ${formatDailyWindowLabel(view)} · ${completed} done · ${inProgress} in progress · ${blocked} blocked`,
    ...sections,
  ]);
};

/** Pretty JSON; views are built with a fixed key order, so output is byte-stable. */
export const renderJson = (view: ReadView | StatusView | DailyView | HandoffView | RecapView): string => `${JSON.stringify(view, null, 2)}\n`;

/** One compact thread per line; an empty result prints nothing. */
export const renderJsonl = (view: ReadView): string => {
  return view.threads.map((thread) => `${JSON.stringify(thread)}\n`).join('');
};

export const renderRecapMarkdown = (view: RecapView): string => {
  if (view.projects.length === 0) {
    return lines([
      view.projectId === null
        ? `No activity in the last ${plural(view.days, 'day')}. Log one with: wl "<note>"`
        : `No activity in the last ${plural(view.days, 'day')} for project ${view.projectId}. Log one with: wl "<note>"`,
    ]);
  }

  const { completed, blocked, inProgress, checkpoints } = view.totals;
  const body = view.projects.flatMap((project) => {
    const completedLines = project.completed.length === 0
      ? []
      : [
          '### Completed',
          ...project.completed.flatMap((thread) => [
            `- [COMPLETED] ${clip(thread.title, 80)} (${shortId(thread.id)})${thread.branch === null ? '' : ` · ${singleLine(thread.branch)}`} · ${plural(thread.checkpointCount, 'checkpoint')}`,
            ...(thread.highlights.length === 0 ? [] : [`  Highlights: ${thread.highlights.map(singleLine).join('; ')}`]),
          ]),
        ];
    const activeLines = project.active.length === 0
      ? []
      : [
          '### Active',
          ...project.active.flatMap((thread) => {
            const nextStep = thread.nextStep?.trim();
            return [
              `- ${thread.active ? '* ' : ''}[${STATUS_LABEL[thread.status]}]${thread.stale ? ' [STALE]' : ''} ${clip(thread.title, 80)} (${shortId(thread.id)})${thread.branch === null ? '' : ` · ${singleLine(thread.branch)}`} · ${plural(thread.checkpointCount, 'checkpoint')}`,
              `  Summary: ${textOr(thread.summary, NO_SUMMARY, DAILY_TEXT_MAX)}`,
              ...(nextStep === undefined || nextStep === '' ? [] : [`  Next: ${clip(nextStep, DAILY_TEXT_MAX)}`]),
            ];
          }),
        ];
    return [
      `## ${projectLabel(project.projectName, project.projectId)}`,
      ...completedLines,
      ...activeLines,
    ];
  });

  return lines([
    `# WorkLog recap · last ${plural(view.days, 'day')} (${view.since.slice(0, 10)}..${view.generatedAt.slice(0, 10)}) · ${completed} completed · ${blocked} blocked · ${inProgress} in progress · ${plural(checkpoints, 'checkpoint')}`,
    ...body,
  ]);
};

/** One compact recap thread per line across projects (completed then active); empty prints nothing. */
export const renderRecapJsonl = (view: RecapView): string => {
  const items = view.projects.flatMap((project) => [...project.completed, ...project.active]);
  return items.map((item) => `${JSON.stringify(item)}\n`).join('');
};
