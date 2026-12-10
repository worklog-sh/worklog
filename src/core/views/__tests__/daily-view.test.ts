import { describe, expect, it } from 'vitest';
import { buildDailyView } from '../daily-view.js';
import { renderDailyMarkdown } from '../format.js';
import { createStorage, hoursAgo, NOW, seed } from './fixtures.js';

describe('buildDailyView', () => {
  it('groups open threads by project, blocked first, then newest', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 'wl-new', at: hoursAgo(1) });
    await seed(storage, { thread: 'wl-blocked', type: 'blocked', at: hoursAgo(30) });
    await seed(storage, { thread: 'wl-old', at: hoursAgo(10) });
    await seed(storage, { thread: 'api-1', project: 'api', projectName: 'API', at: hoursAgo(3) });
    await seed(storage, { thread: 'wl-done', type: 'completed', at: hoursAgo(1) });

    const view = await buildDailyView(storage, {}, NOW);
    expect(view.projects.map(({ projectId, threads }) => [projectId, threads.map(({ id }) => id)])).toEqual([
      ['api', ['api-1']],
      ['worklog', ['wl-blocked', 'wl-new', 'wl-old']],
    ]);
    expect(view.totals).toEqual({ blocked: 1, inProgress: 3, stale: 0 });
    expect(view.staleAfterHours).toBe(72);
  });

  it('flags in_progress threads as stale only after 72 hours', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 'h71', at: hoursAgo(71) });
    await seed(storage, { thread: 'h72', at: hoursAgo(72) });
    await seed(storage, { thread: 'h73', at: hoursAgo(73) });
    await seed(storage, { thread: 'b73', type: 'blocked', at: hoursAgo(73) });

    const threads = (await buildDailyView(storage, {}, NOW)).projects.flatMap((project) => project.threads);
    expect(Object.fromEntries(threads.map(({ id, stale }) => [id, stale]))).toEqual({
      b73: false, h71: false, h72: false, h73: true,
    });
  });

  it('filters by project and renders the briefing', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 'wl-blocked', type: 'blocked', title: 'Fix spool', summary: 'Replay drops rows', nextStep: 'Add retry', at: hoursAgo(26) });
    await seed(storage, { thread: 'wl-stale', title: 'Read engine', summary: 'Draft types', at: hoursAgo(96) });
    await seed(storage, { thread: 'api-1', project: 'api', at: hoursAgo(1) });

    const view = await buildDailyView(storage, { project: 'WorkLog' }, NOW);
    const markdown = renderDailyMarkdown(view, NOW);
    expect(markdown).toBe([
      '# Daily briefing · 2026-12-08 · 1 blocked · 1 in progress · 1 stale',
      '## worklog',
      '- [BLOCKED] Fix spool (wl-block) · updated 2026-12-07 10:00Z (26h)',
      '  Summary: Replay drops rows',
      '  Next: Add retry',
      '- [IN PROGRESS] [STALE] Read engine (wl-stale) · updated 2026-12-04 12:00Z (4d)',
      '  Summary: Draft types',
      '',
    ].join('\n'));
    expect(markdown).not.toContain('null');
    expect(markdown).not.toContain('undefined');
  });

  it('renders an empty state when nothing is active', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 'done', type: 'completed', at: hoursAgo(1) });
    const view = await buildDailyView(storage, {}, NOW);
    expect(view.projects).toEqual([]);
    expect(renderDailyMarkdown(view, NOW)).toBe('No active threads. Log one with: wl "<note>"\n');
  });

  it('preserves a sticky semantic next_step across null-nextStep git and manual checkpoints', async () => {
    const storage = await createStorage();
    await seed(storage, {
      thread: 't-sticky',
      title: 'OAuth PKCE',
      source: 'agent',
      summary: 'Implemented verifier',
      nextStep: 'Wire callback route',
      branch: 'feat/oauth',
      at: hoursAgo(5),
    });
    // Passive post-commit hook write (source: 'git', nextStep omitted / null)
    await seed(storage, {
      thread: 't-sticky',
      source: 'git',
      summary: 'chore: format files',
      branch: 'feat/oauth',
      at: hoursAgo(3),
    });
    // Quick manual note without --next
    await seed(storage, {
      thread: 't-sticky',
      source: 'manual',
      summary: 'Checked logs locally',
      at: hoursAgo(2),
    });

    const view = await buildDailyView(storage, {}, NOW);
    expect(view.projects[0]?.threads[0]).toMatchObject({
      summary: 'Checked logs locally',
      nextStep: 'Wire callback route',
    });
    expect(renderDailyMarkdown(view, NOW)).toContain('Next: Wire callback route');

    // A newer non-null next_step supersedes the previous one.
    await seed(storage, {
      thread: 't-sticky',
      source: 'agent',
      summary: 'Wired callback route',
      nextStep: 'Add E2E test',
      at: hoursAgo(1),
    });
    const updated = await buildDailyView(storage, {}, NOW);
    expect(updated.projects[0]?.threads[0]?.nextStep).toBe('Add E2E test');
  });
});
