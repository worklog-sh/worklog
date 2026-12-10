import { clip } from './budget.js';
import { formatAge, formatTimestamp, shortId } from './time.js';
import type { DailyView, HandoffView, ReadView, ThreadView } from './types.js';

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
  return text === null || text.trim() === '' ? fallback : clip(text, max);
};

const projectLabel = (name: string, id: string): string => (name === id ? name : `${name} (\`${id}\`)`);

export const renderReadMarkdown = (view: ReadView): string => {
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
    const branch = thread.branch === null ? '' : ` · ${thread.branch}`;
    return [
      `- ${active}${flags} ${thread.projectName} · ${clip(thread.title, 80)}${branch} · ${formatTimestamp(thread.updatedAt)} · ${shortId(thread.id)}`,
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

export const renderDailyMarkdown = (view: DailyView, now: Date): string => {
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
        `- ${thread.active ? '* ' : ''}[${STATUS_LABEL[thread.status]}]${thread.stale ? ' [STALE]' : ''} ${clip(thread.title, 80)} (${shortId(thread.id)})${thread.branch === null ? '' : ` · ${thread.branch}`} · updated ${formatTimestamp(thread.updatedAt)} (${formatAge(thread.updatedAt, now)})`,
        `  Summary: ${textOr(thread.summary, NO_SUMMARY, DAILY_TEXT_MAX)}`,
        ...(nextStep === undefined || nextStep === '' ? [] : [`  Next: ${clip(nextStep, DAILY_TEXT_MAX)}`]),
      ];
    }),
  ]);
  return lines([
    `# Daily briefing · ${view.generatedAt.slice(0, 10)} · ${blocked} blocked · ${inProgress} in progress · ${stale} stale`,
    ...body,
  ]);
};

/** Pretty JSON; views are built with a fixed key order, so output is byte-stable. */
export const renderJson = (view: ReadView | DailyView | HandoffView): string => `${JSON.stringify(view, null, 2)}\n`;

/** One compact thread per line; an empty result prints nothing. */
export const renderJsonl = (view: ReadView): string => {
  return view.threads.map((thread) => `${JSON.stringify(thread)}\n`).join('');
};
