import { MAX_PAGE_LIMIT, NotFoundError } from '../../storage/contracts.js';
import type { Checkpoint, Project, Thread } from '../../storage/contracts.js';
import { clip, codePointLength, estimateTokens, HANDOFF_MAX_CHARS, singleLine } from './budget.js';
import { NO_SUMMARY } from './format.js';
import { OPEN_STATUSES, resolveProject, toThreadView } from './project.js';
import { assertLimit } from './read-view.js';
import { assertValidDate, formatAge, formatTimestamp } from './time.js';
import type { CheckpointView, HandoffOptions, HandoffTarget, HandoffView, ThreadView, ViewStorage } from './types.js';

export const HANDOFF_DEFAULT_LIMIT = 5;
export const HANDOFF_MAX_LIMIT = 20;

const TITLE_MAX = 80;
const NAME_MAX = 64;
const CHECKPOINT_SUMMARY_MAX = 240;
const LATEST_SUMMARY_MAX = 600;
const LATEST_SUMMARY_FLOOR = 120;

const EMPTY_MARKDOWN = 'No active WorkLog threads to hand off. Log one with: wl "<note>"\n';
const CLOSING_LINE = 'Resume from the next step above; confirm it with the user before large changes.';
const CLOSING_LINE_NO_NEXT = 'Review the latest summary above and confirm next actions with the user.';

type Draft = {
  thread: ThreadView;
  summaryText: string;
  nextText: string | null;
  history: CheckpointView[];
  omitted: number;
};

const targetThreadForProject = async (storage: ViewStorage, project: Project): Promise<Thread | null> => {
  if (project.activeThreadId !== null) {
    const active = await storage.getThreadById(project.activeThreadId);
    if (active !== null && active.archivedAt === undefined) {
      return active;
    }
  }
  const [open] = await storage.listThreads({ projectId: project.id, status: OPEN_STATUSES, limit: 1 });
  if (open !== undefined) {
    return open;
  }
  const [any] = await storage.listThreads({ projectId: project.id, limit: 1 });
  return any ?? null;
};

/** --thread, then --project (active first), then the cwd project (active first), then the newest open thread anywhere. */
const findTarget = async (storage: ViewStorage, target: HandoffTarget): Promise<Thread | null> => {
  if ('threadId' in target) {
    const thread = await storage.getThreadById(target.threadId);
    if (thread === null) {
      throw new NotFoundError(`Thread "${target.threadId}" was not found.`);
    }
    return thread;
  }
  if ('project' in target) {
    const project = await resolveProject(storage, target.project);
    const thread = await targetThreadForProject(storage, project);
    if (thread === null) {
      throw new NotFoundError(`Project "${project.id}" has no threads.`);
    }
    return thread;
  }
  if (target.inferredProject !== null) {
    const project = await storage.findProject(target.inferredProject);
    const thread = project === null ? null : await targetThreadForProject(storage, project);
    if (thread !== null) {
      return thread;
    }
  }
  const [newest] = await storage.listThreads({ status: OPEN_STATUSES, limit: 1 });
  return newest ?? null;
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const renderDraft = (draft: Draft, now: Date): string => {
  const { thread, history, omitted } = draft;
  const flags = `${thread.active ? ' [active]' : ''}${thread.stale ? ' [STALE]' : ''}${thread.archived ? ' [archived]' : ''}`;
  const project = thread.projectName === thread.projectId
    ? thread.projectName
    : `${thread.projectName} (\`${thread.projectId}\`)`;
  const recent = history.length === 0 && omitted === 0 ? [] : [
    '### Recent checkpoints (newest first)',
    ...history.map((checkpoint) => `- ${formatTimestamp(checkpoint.createdAt)} · ${checkpoint.type} · ${checkpoint.summary}`),
    ...(omitted === 0 ? [] : [`_${plural(omitted, 'older checkpoint')} omitted._`]),
  ];
  return `${[
    `## WorkLog handoff: ${thread.title}`,
    `- Thread: ${thread.id}`,
    `- Project: ${project}`,
    `- Status: ${thread.status}${flags} · updated ${formatTimestamp(thread.updatedAt)} (${formatAge(thread.updatedAt, now)})`,
    ...(thread.branch === null ? [] : [`- Branch: ${thread.branch}`]),
    '### Latest summary',
    draft.summaryText,
    ...(draft.nextText === null ? [] : ['### Next step', draft.nextText]),
    ...recent,
    draft.nextText === null ? CLOSING_LINE_NO_NEXT : CLOSING_LINE,
  ].join('\n')}\n`;
};

/** Applies the budget steps in order; nextStep is shortened only as the last resort. */
const fitToBudget = (draft: Draft, now: Date): Draft => {
  const over = (candidate: Draft): boolean => codePointLength(renderDraft(candidate, now)) > HANDOFF_MAX_CHARS;
  let fitted = draft;

  while (over(fitted) && fitted.history.length > 0) {
    fitted = { ...fitted, history: fitted.history.slice(0, -1), omitted: fitted.omitted + 1 };
  }
  if (over(fitted)) {
    const room = HANDOFF_MAX_CHARS - codePointLength(renderDraft({ ...fitted, summaryText: '' }, now));
    fitted = { ...fitted, summaryText: clip(fitted.summaryText, Math.max(LATEST_SUMMARY_FLOOR, room)) };
  }
  if (over(fitted) && fitted.nextText !== null) {
    const room = HANDOFF_MAX_CHARS - codePointLength(renderDraft({ ...fitted, nextText: '' }, now));
    fitted = { ...fitted, nextText: clip(fitted.nextText, Math.max(0, room)) };
  }
  return fitted;
};

const toCheckpointView = (checkpoint: Checkpoint): CheckpointView => ({
  id: checkpoint.id,
  type: checkpoint.type,
  source: checkpoint.source,
  summary: clip(checkpoint.summary, CHECKPOINT_SUMMARY_MAX),
  branch: checkpoint.branch ?? null,
  createdAt: checkpoint.createdAt,
});

const listAllThreadCheckpoints = async (storage: ViewStorage, threadId: string): Promise<Checkpoint[]> => {
  const checkpoints: Checkpoint[] = [];
  for (let offset = 0; ; offset += MAX_PAGE_LIMIT) {
    const page = await storage.listCheckpoints({ threadId, order: 'desc', offset, limit: MAX_PAGE_LIMIT });
    checkpoints.push(...page);
    if (page.length < MAX_PAGE_LIMIT) {
      return checkpoints;
    }
  }
};

/** Copy-ready Markdown for a fresh agent session, capped at HANDOFF_MAX_CHARS code points. */
export const buildHandoffView = async (
  storage: ViewStorage,
  target: HandoffTarget,
  options: HandoffOptions,
  now: Date,
): Promise<HandoffView> => {
  assertValidDate(now);
  const limit = options.limit ?? HANDOFF_DEFAULT_LIMIT;
  assertLimit(limit, HANDOFF_MAX_LIMIT);
  const generatedAt = now.toISOString();

  const thread = await findTarget(storage, target);
  if (thread === null) {
    return {
      kind: 'handoff',
      generatedAt,
      thread: null,
      checkpoints: [],
      omittedCheckpoints: 0,
      budget: { maxChars: HANDOFF_MAX_CHARS, usedChars: codePointLength(EMPTY_MARKDOWN), estimatedTokens: estimateTokens(EMPTY_MARKDOWN) },
      markdown: EMPTY_MARKDOWN,
    };
  }

  const project = await storage.findProject(thread.projectId);
  const view = toThreadView(
    thread,
    project?.displayName ?? thread.projectId,
    now,
    project?.activeThreadId === thread.id,
  );
  const checkpoints = await listAllThreadCheckpoints(storage, thread.id);
  const latestBranch = view.branch ?? checkpoints.find((checkpoint) => checkpoint.branch !== undefined)?.branch ?? null;
  const olderCheckpoints = checkpoints.filter(({ id }) => id !== thread.latestCheckpointId);
  const history = olderCheckpoints.slice(0, limit).map(toCheckpointView);
  const omittedByLimit = olderCheckpoints.length - history.length;

  const summary = view.summary === null ? null : clip(view.summary, LATEST_SUMMARY_MAX);
  const rawNextStep = view.nextStep === null ? null : singleLine(view.nextStep);
  const nextStep = rawNextStep === null || rawNextStep === '' ? null : rawNextStep;
  const fitted = fitToBudget({
    thread: {
      ...view,
      projectName: clip(view.projectName, NAME_MAX),
      title: clip(view.title, TITLE_MAX),
      branch: latestBranch === null ? null : clip(latestBranch, NAME_MAX),
    },
    summaryText: summary === null || summary === '' ? NO_SUMMARY : summary,
    nextText: nextStep,
    history,
    omitted: omittedByLimit,
  }, now);

  const markdown = renderDraft(fitted, now);
  return {
    kind: 'handoff',
    generatedAt,
    thread: {
      ...fitted.thread,
      summary: summary === null ? null : fitted.summaryText,
      nextStep: fitted.nextText,
    },
    checkpoints: fitted.history,
    omittedCheckpoints: fitted.omitted,
    budget: { maxChars: HANDOFF_MAX_CHARS, usedChars: codePointLength(markdown), estimatedTokens: estimateTokens(markdown) },
    markdown,
  };
};
