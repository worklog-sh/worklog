import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NotFoundError } from '../../../storage/errors.js';
import { clip, codePointLength, estimateTokens, HANDOFF_MAX_CHARS } from '../budget.js';
import { buildHandoffView } from '../handoff-view.js';
import { inferProjectFromCwd } from '../infer-project.js';
import { UnknownProjectError } from '../project.js';
import { createStorage, hoursAgo, NOW, seed } from './fixtures.js';

describe('clip and estimateTokens', () => {
  it('collapses whitespace, strips ANSI/Bidi/tag chars, and ends shortened text with an ellipsis', () => {
    expect(clip('  a \n b  ', 10)).toBe('a b');
    expect(clip('hi \x1b[31mred\x1b[0m \x1b]8;;https://evil.test\x07x\x1b]8;;\x07 \u202Ey\u{E0041}', 30)).toBe('hi red x y');
    expect(clip('abcdefghij', 5)).toBe('abcd…');
    expect(codePointLength(clip('😀'.repeat(10), 5))).toBe(5);
    expect(estimateTokens('abcde')).toBe(2);
  });
});

describe('buildHandoffView', () => {
  it('renders the thread with recent checkpoints, skipping the latest one', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 't1', title: 'Fix spool', branch: 'fix/spool', type: 'start', summary: 'Started', at: hoursAgo(30), id: 'c1' });
    await seed(storage, { thread: 't1', type: 'decision', summary: 'Use per-file locks', at: hoursAgo(28), id: 'c2' });
    await seed(storage, { thread: 't1', type: 'blocked', summary: 'Replay drops rows', nextStep: 'Add retry', at: hoursAgo(26), id: 'c3' });

    const view = await buildHandoffView(storage, { threadId: 't1' }, {}, NOW);
    expect(view.markdown).toBe([
      '## WorkLog handoff: Fix spool',
      '- Thread: t1',
      '- Project: worklog',
      '- Status: blocked · updated 2026-12-07 10:00Z (26h)',
      '- Branch: fix/spool',
      '### Latest summary',
      'Replay drops rows',
      '### Next step',
      'Add retry',
      '### Recent checkpoints (newest first)',
      '- 2026-12-07 08:00Z · decision · Use per-file locks',
      '- 2026-12-07 06:00Z · start · Started',
      'Resume from the next step above; confirm it with the user before large changes.',
      '',
    ].join('\n'));
    expect(view.checkpoints.map(({ id }) => id)).toEqual(['c2', 'c1']);
    expect(view.budget.usedChars).toBe(codePointLength(view.markdown));
  });

  it('respects --limit, reports accurate omitted count, and omits Next step when nextStep is null', async () => {
    const storage = await createStorage();
    for (let index = 0; index < 8; index += 1) {
      await seed(storage, { thread: 't1', summary: `Step ${index}`, at: hoursAgo(20 - index) });
    }
    const view = await buildHandoffView(storage, { threadId: 't1' }, { limit: 2 }, NOW);
    expect(view.checkpoints.map(({ summary }) => summary)).toEqual(['Step 6', 'Step 5']);
    expect(view.omittedCheckpoints).toBe(5);
    expect(view.markdown).toContain('_5 older checkpoints omitted._');
    expect(view.markdown).not.toContain('### Next step');
    expect(view.markdown).not.toContain('null');
    expect(view.markdown).toContain('Review the latest summary above and confirm next actions with the user.');
    expect(view.thread?.nextStep).toBeNull();
  });

  it('stays under the budget with long histories, trimming oldest checkpoints first', async () => {
    const storage = await createStorage();
    for (let index = 0; index < 50; index += 1) {
      await seed(storage, { thread: 't1', summary: `${index} ${'x'.repeat(2000)}`, nextStep: 'Run the migration', at: hoursAgo(60 - index) });
    }
    const view = await buildHandoffView(storage, { threadId: 't1' }, { limit: 20 }, NOW);
    expect(view.budget.usedChars).toBeLessThanOrEqual(HANDOFF_MAX_CHARS);
    expect(view.budget.estimatedTokens).toBeLessThanOrEqual(500);
    expect(view.markdown).toContain('### Next step\nRun the migration\n');
    expect(view.omittedCheckpoints).toBe(49 - view.checkpoints.length);
    expect(view.checkpoints[0]?.summary.startsWith('48 ')).toBe(true);
    expect(view.markdown).toContain(`_${view.omittedCheckpoints} older checkpoints omitted._`);
  });

  it('keeps the full next step when long history and a 5 KB next step collide', async () => {
    const storage = await createStorage();
    const nextStep = `NEXT ${'n'.repeat(5000)}`;
    for (let index = 0; index < 50; index += 1) {
      await seed(storage, { thread: 't1', summary: `${index} ${'x'.repeat(2000)}`, nextStep, at: hoursAgo(60 - index) });
    }
    const view = await buildHandoffView(storage, { threadId: 't1' }, { limit: 20 }, NOW);
    expect(view.budget.usedChars).toBeLessThanOrEqual(HANDOFF_MAX_CHARS);
    expect(view.budget.estimatedTokens).toBeLessThanOrEqual(500);
    expect(view.checkpoints).toEqual([]);
    expect(view.omittedCheckpoints).toBe(49);
    expect(view.markdown).toContain('_49 older checkpoints omitted._');
    expect(codePointLength(view.thread?.summary ?? '')).toBe(120);
    expect(view.markdown).toContain('### Next step\nNEXT nnn');
    expect(codePointLength(view.thread?.nextStep ?? '')).toBeGreaterThan(1200);
  });

  it('cuts nextStep last when a single checkpoint exceeds the budget', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 't1', title: 'T'.repeat(300), summary: 's'.repeat(5000), nextStep: `NEXT ${'n'.repeat(5000)}`, at: hoursAgo(1) });
    const view = await buildHandoffView(storage, { threadId: 't1' }, {}, NOW);
    expect(view.budget.usedChars).toBeLessThanOrEqual(HANDOFF_MAX_CHARS);
    expect(codePointLength(view.thread?.summary ?? '')).toBe(120);
    expect(view.thread?.nextStep?.startsWith('NEXT ')).toBe(true);
    expect(codePointLength(view.thread?.nextStep ?? '')).toBeGreaterThan(1200);
    expect(view.markdown).toBe((await buildHandoffView(storage, { threadId: 't1' }, {}, NOW)).markdown);
  });

  it('resolves targets: project, inferred project, newest open thread, or empty', async () => {
    const storage = await createStorage();
    expect((await buildHandoffView(storage, { inferredProject: null }, {}, NOW)).thread).toBeNull();

    await seed(storage, { thread: 'wl-open', at: hoursAgo(5) });
    await seed(storage, { thread: 'wl-done', type: 'completed', at: hoursAgo(1) });
    await seed(storage, { thread: 'api-open', project: 'api', at: hoursAgo(2) });
    await seed(storage, { thread: 'docs-done', project: 'docs', type: 'completed', at: hoursAgo(3) });

    const id = async (target: Parameters<typeof buildHandoffView>[1]) => (await buildHandoffView(storage, target, {}, NOW)).thread?.id;
    expect(await id({ project: 'WorkLog' })).toBe('wl-open');
    expect(await id({ project: 'docs' })).toBe('docs-done');
    expect(await id({ inferredProject: 'worklog' })).toBe('wl-open');
    expect(await id({ inferredProject: 'unknown' })).toBe('api-open');
    await expect(id({ threadId: 'missing' })).rejects.toThrow(NotFoundError);
    await expect(id({ project: 'missing' })).rejects.toThrow(UnknownProjectError);
  });

  it('prioritizes the project active thread and marks it [active] in Markdown', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 'older-active', project: 'worklog', title: 'Active task', branch: 'feat/active', at: hoursAgo(10) });
    await seed(storage, { thread: 'newer-other', project: 'worklog', title: 'Other task', at: hoursAgo(1) });
    await storage.setActiveThread('worklog', 'older-active');

    const view = await buildHandoffView(storage, { project: 'worklog' }, {}, NOW);
    expect(view.thread?.id).toBe('older-active');
    expect(view.thread?.active).toBe(true);
    expect(view.markdown).toContain('[active]');
    expect(view.markdown).toContain('- Branch: feat/active');
  });

  it('preserves a sticky semantic next_step in handoff after a post-commit git checkpoint and clears it on completed', async () => {
    const storage = await createStorage();
    await seed(storage, {
      thread: 't-sticky',
      title: 'Migration v3',
      source: 'agent',
      summary: 'Added active_thread_id',
      nextStep: 'Run forward migration tests',
      branch: 'feat/v3',
      at: hoursAgo(4),
    });
    await seed(storage, {
      thread: 't-sticky',
      source: 'git',
      summary: 'commit: fix lint',
      branch: 'feat/v3',
      at: hoursAgo(2),
    });

    const openHandoff = await buildHandoffView(storage, { threadId: 't-sticky' }, {}, NOW);
    expect(openHandoff.thread?.nextStep).toBe('Run forward migration tests');
    expect(openHandoff.markdown).toContain('Run forward migration tests');
    expect(openHandoff.markdown).toContain('commit: fix lint');

    await seed(storage, {
      thread: 't-sticky',
      source: 'manual',
      type: 'completed',
      summary: 'Merged PR',
      at: hoursAgo(1),
    });
    const completedHandoff = await buildHandoffView(storage, { threadId: 't-sticky' }, {}, NOW);
    expect(completedHandoff.thread?.nextStep).toBeNull();
    expect(completedHandoff.markdown).not.toContain('### Next step');
    expect(completedHandoff.markdown).not.toContain('Run forward migration tests');
  });
});

describe('inferProjectFromCwd', () => {
  const root = path.resolve('/repos/my-app');
  const files = (entries: Record<string, string>) => (file: string) => entries[path.resolve(file)] ?? null;

  it('prefers the origin remote, then the repo folder, then the cwd folder', () => {
    const config = '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://example.com/x/other.git\n[remote "origin"]\n\turl = git@github.com:me/WorkLog.git\n';
    expect(inferProjectFromCwd(path.join(root, 'src'), files({ [path.join(root, '.git', 'config')]: config }))).toBe('worklog');
    expect(inferProjectFromCwd(root, files({ [path.join(root, '.git', 'config')]: '[core]\n' }))).toBe('my-app');
    expect(inferProjectFromCwd(path.join(root, 'src'), files({}))).toBe('src');
  });

  it('follows .git files for worktrees', () => {
    const worktree = path.resolve('/wt/feature');
    const gitDir = path.join(root, '.git', 'worktrees', 'feature');
    expect(inferProjectFromCwd(worktree, files({
      [path.join(worktree, '.git')]: `gitdir: ${gitDir}\n`,
      [path.join(gitDir, 'commondir')]: '../..\n',
      [path.join(root, '.git', 'config')]: '[remote "origin"]\n\turl = https://github.com/me/my-app.git\n',
    }))).toBe('my-app');
  });
});
