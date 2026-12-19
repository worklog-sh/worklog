import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../../storage/contracts.js';
import { buildDailyView } from '../daily-view.js';
import { renderDailyMarkdown } from '../format.js';
import { createStorage, hoursAgo, NOW, seed } from './fixtures.js';

describe('buildDailyView', () => {
  it('defaults to since last active day, including yesterday morning work (>24h ago) and all open blockers', async () => {
    const storage = await createStorage();
    // NOW is 2026-12-08T12:00:00Z; yesterday morning (27h ago = 2026-12-07T09:00:00Z) should be included.
    await seed(storage, {
      thread: 'wl-done-yday',
      type: 'completed',
      title: 'Ship retry backoff',
      summary: 'Merged PR #42',
      at: hoursAgo(27),
    });
    await seed(storage, {
      thread: 'wl-active-today',
      title: 'OAuth PKCE',
      summary: 'Added verifier',
      nextStep: 'Wire callback',
      branch: 'feat/oauth',
      at: hoursAgo(2),
    });
    // Old untouched in-progress thread from 4 days ago should NOT show in daily standup.
    await seed(storage, {
      thread: 'wl-old-wip',
      title: 'Backfill invoices',
      at: hoursAgo(96),
    });
    // Old blocker from 10 days ago MUST still show in daily standup.
    await seed(storage, {
      thread: 'api-old-blocker',
      project: 'api',
      projectName: 'API',
      type: 'blocked',
      title: 'Staging secret rotation',
      summary: 'Waiting on DevOps',
      nextStep: 'Ping platform team',
      at: hoursAgo(240),
    });

    const view = await buildDailyView(storage, {}, NOW);
    expect(view.windowMode).toBe('last_active_day');
    expect(view.days).toBeNull();
    expect(view.since).toBe('2026-12-07T00:00:00.000Z');
    expect(view.totals).toEqual({ completed: 1, inProgress: 1, blocked: 1 });
    expect(view.completed.map(({ id }) => id)).toEqual(['wl-done-yday']);
    expect(view.inProgress.map(({ id }) => id)).toEqual(['wl-active-today']);
    expect(view.blocked.map(({ id }) => id)).toEqual(['api-old-blocker']);
  });

  it('spans weekends automatically by starting from the last active calendar day (up to 7 days back)', async () => {
    const storage = await createStorage();
    // NOW is Tuesday 2026-12-08T12:00Z; pretend last active work was 3 days earlier (2026-12-05T15:00Z).
    await seed(storage, {
      thread: 'fri-done',
      type: 'completed',
      title: 'Friday release',
      summary: 'Tagged v0.2',
      at: '2026-12-05T15:00:00.000Z',
    });
    await seed(storage, {
      thread: 'older-done',
      type: 'completed',
      title: 'Earlier sprint work',
      at: '2026-12-03T15:00:00.000Z',
    });

    const view = await buildDailyView(storage, {}, NOW);
    expect(view.since).toBe('2026-12-05T00:00:00.000Z');
    expect(view.completed.map(({ id }) => id)).toEqual(['fri-done']);
  });

  it('falls back to yesterday UTC when prior activity is older than 7 days', async () => {
    const storage = await createStorage();
    await seed(storage, {
      thread: 'ancient-done',
      type: 'completed',
      at: hoursAgo(24 * 10),
    });
    await seed(storage, {
      thread: 'today-wip',
      at: hoursAgo(1),
    });

    const view = await buildDailyView(storage, {}, NOW);
    expect(view.since).toBe('2026-12-07T00:00:00.000Z');
    expect(view.completed).toEqual([]);
    expect(view.inProgress.map(({ id }) => id)).toEqual(['today-wip']);
  });

  it('excludes previously completed threads that only received a later decision/handoff note', async () => {
    const storage = await createStorage();
    await seed(storage, {
      thread: 'old-done',
      type: 'completed',
      summary: 'Finished last week',
      at: hoursAgo(24 * 5),
    });
    await seed(storage, {
      thread: 'old-done',
      type: 'decision',
      summary: 'Noted follow-up link',
      at: hoursAgo(1),
    });

    const view = await buildDailyView(storage, { days: 1 }, NOW);
    expect(view.completed).toEqual([]);
  });

  it('supports explicit --days rolling window and validates bounds', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 'd2-done', type: 'completed', at: hoursAgo(36) });
    await seed(storage, { thread: 'd5-done', type: 'completed', at: hoursAgo(24 * 5) });

    const twoDays = await buildDailyView(storage, { days: 2 }, NOW);
    expect(twoDays.windowMode).toBe('days');
    expect(twoDays.days).toBe(2);
    expect(twoDays.completed.map(({ id }) => id)).toEqual(['d2-done']);

    for (const invalid of [0, -1, 91, 1.5]) {
      await expect(buildDailyView(storage, { days: invalid }, NOW)).rejects.toThrow(ValidationError);
    }
  });

  it('filters by project and renders standup Markdown sections in Done -> In progress -> Blocked order', async () => {
    const storage = await createStorage();
    await seed(storage, {
      thread: 'wl-done',
      type: 'completed',
      title: 'Fix spool',
      summary: 'Merged retry fix',
      at: hoursAgo(5),
    });
    await seed(storage, {
      thread: 'wl-wip',
      title: 'OAuth PKCE',
      summary: 'Added verifier',
      nextStep: 'Wire callback',
      branch: 'feat/oauth',
      at: hoursAgo(2),
    });
    await seed(storage, {
      thread: 'wl-blocked',
      type: 'blocked',
      title: 'Rotate staging key',
      summary: 'Waiting on IAM',
      nextStep: 'Ping security',
      at: hoursAgo(48),
    });
    await seed(storage, { thread: 'api-1', project: 'api', at: hoursAgo(1) });

    const view = await buildDailyView(storage, { project: 'WorkLog' }, NOW);
    const markdown = renderDailyMarkdown(view, NOW);
    expect(markdown).toBe([
      '# Daily standup · 2026-12-08 · since 2026-12-06 · 1 done · 1 in progress · 1 blocked',
      '## Done',
      '- [COMPLETED] worklog · Fix spool (wl-done) · completed 2026-12-08 07:00Z (5h)',
      '  Summary: Merged retry fix',
      '## In progress',
      '- [IN PROGRESS] worklog · OAuth PKCE (wl-wip) · feat/oauth · updated 2026-12-08 10:00Z (2h)',
      '  Summary: Added verifier',
      '  Next: Wire callback',
      '## Blocked',
      '- [BLOCKED] worklog · Rotate staging key (wl-block) · updated 2026-12-06 12:00Z (2d)',
      '  Summary: Waiting on IAM',
      '  Next: Ping security',
      '',
    ].join('\n'));
    expect(markdown).not.toContain('null');
    expect(markdown).not.toContain('undefined');
  });

  it('includes checkpoint-less threads created via wl start and counts them as active days', async () => {
    const storage = await createStorage();
    await storage.ensureProject({ key: 'worklog', displayName: 'worklog' }, '2026-12-05T14:00:00.000Z');
    // Thread started 3 days earlier with zero checkpoints (like plain `wl start "<title>"`).
    await storage.createThread({
      id: 'started-fri',
      projectId: 'worklog',
      title: 'Plan v0.3 milestones',
      createdAt: '2026-12-05T14:00:00.000Z',
    });
    // Thread started today with zero checkpoints.
    await storage.createThread({
      id: 'started-today',
      projectId: 'worklog',
      title: 'Draft release notes',
      createdAt: hoursAgo(1),
    });

    const view = await buildDailyView(storage, {}, NOW);
    expect(view.since).toBe('2026-12-05T00:00:00.000Z');
    expect(view.inProgress.map(({ id }) => id)).toEqual(['started-today', 'started-fri']);
  });

  it('excludes threads completed after `now` from a point-in-time standup view', async () => {
    const storage = await createStorage();
    await seed(storage, {
      thread: 'future-done',
      type: 'progress',
      summary: 'Working at noon',
      at: hoursAgo(2),
    });
    await seed(storage, {
      thread: 'future-done',
      type: 'completed',
      summary: 'Finished later',
      at: new Date(NOW.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    });

    const view = await buildDailyView(storage, { days: 1 }, NOW);
    expect(view.completed).toEqual([]);
  });

  it('renders an empty state when there is no recent activity or blockers', async () => {
    const storage = await createStorage();
    const view = await buildDailyView(storage, {}, NOW);
    expect(view.totals).toEqual({ completed: 0, inProgress: 0, blocked: 0 });
    expect(renderDailyMarkdown(view, NOW)).toBe('No recent activity or blockers. Start one with: wl start "<title>"\n');
  });
});
