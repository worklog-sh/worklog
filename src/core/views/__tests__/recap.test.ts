import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../../storage/contracts.js';
import { renderJson, renderRecapJsonl, renderRecapMarkdown } from '../format.js';
import { buildRecapView } from '../recap.js';
import { createStorage, hoursAgo, NOW, seed } from './fixtures.js';

describe('buildRecapView', () => {
  it('defaults to 7 days and excludes checkpoints outside the window', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 'in-window', title: 'Recent task', summary: 'Shipped recap', at: hoursAgo(24 * 3) });
    await seed(storage, { thread: 'too-old', title: 'Old task', summary: 'Last month work', at: hoursAgo(24 * 10) });

    const view = await buildRecapView(storage, {}, NOW);

    expect(view.days).toBe(7);
    expect(view.since).toBe(new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString());
    expect(view.generatedAt).toBe(NOW.toISOString());
    expect(view.totals).toEqual({ projects: 1, completed: 0, blocked: 0, inProgress: 1, checkpoints: 1 });
    expect(view.projects[0]?.active.map((t) => t.id)).toEqual(['in-window']);
  });

  it('groups by project, separates Completed vs Active (blocked before in_progress), and preserves sticky nextStep', async () => {
    const storage = await createStorage();
    await seed(storage, {
      thread: 't-done',
      project: 'beta',
      projectName: 'Beta',
      title: 'Finish migration',
      status: 'completed',
      type: 'completed',
      branch: 'feat/migrate',
      summary: 'Migration merged',
      nextStep: 'should be cleared on completed',
      at: hoursAgo(6),
    });
    await seed(storage, {
      thread: 't-open',
      project: 'alpha',
      projectName: 'Alpha',
      title: 'Build recap',
      status: 'in_progress',
      summary: 'Drafted query',
      nextStep: 'Add JSONL tests',
      at: hoursAgo(4),
    });
    await seed(storage, {
      thread: 't-open',
      project: 'alpha',
      projectName: 'Alpha',
      source: 'git',
      branch: 'feat/recap',
      summary: 'git commit: wip',
      at: hoursAgo(2),
    });
    await seed(storage, {
      thread: 't-blocked',
      project: 'alpha',
      projectName: 'Alpha',
      title: 'DNS rollout',
      status: 'blocked',
      type: 'blocked',
      summary: 'Waiting on infra',
      nextStep: 'Ping SRE',
      at: hoursAgo(5),
    });

    const view = await buildRecapView(storage, { days: 7 }, NOW);

    expect(view.projects.map((p) => p.projectId)).toEqual(['alpha', 'beta']);
    const alpha = view.projects[0]!;
    const beta = view.projects[1]!;

    expect(alpha.completed).toHaveLength(0);
    expect(alpha.active.map((t) => t.id)).toEqual(['t-blocked', 't-open']);
    expect(alpha.active[1]?.nextStep).toBe('Add JSONL tests');
    expect(alpha.active[1]?.checkpointCount).toBe(2);

    expect(beta.completed.map((t) => t.id)).toEqual(['t-done']);
    expect(beta.completed[0]?.nextStep).toBeNull();
    expect(beta.active).toHaveLength(0);

    const md = renderRecapMarkdown(view);
    expect(md).toContain('# WorkLog recap · last 7 days');
    expect(md).toContain('### Active');
    expect(md).toContain('### Completed');
    expect(md).toContain('[BLOCKED] DNS rollout');
    expect(md).toContain('Next: Add JSONL tests');
    expect(md).not.toContain('should be cleared on completed');

    const jsonl = renderRecapJsonl(view).trim().split('\n').map((line) => JSON.parse(line));
    expect(jsonl).toHaveLength(3);
    expect(JSON.parse(renderJson(view)).kind).toBe('recap');
  });

  it('includes auto-archived completed threads for --days 30', async () => {
    const storage = await createStorage();
    await seed(storage, {
      thread: 't-archived',
      title: 'Old shipped feature',
      status: 'completed',
      type: 'completed',
      summary: 'Shipped 20 days ago',
      at: hoursAgo(24 * 20),
    });
    await storage.archiveCompletedThreads(hoursAgo(24 * 14), NOW.toISOString());

    const view = await buildRecapView(storage, { days: 30 }, NOW);
    expect(view.totals.completed).toBe(1);
    expect(view.projects[0]?.completed[0]?.id).toBe('t-archived');
    expect(view.projects[0]?.completed[0]?.archived).toBe(true);
  });

  it('filters by normalized --project and renders graceful empty state', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 't1', project: 'my-app', projectName: 'My App', at: hoursAgo(24 * 12) });

    const empty = await buildRecapView(storage, { days: 7, project: 'My_App.git' }, NOW);
    expect(empty.projects).toEqual([]);
    expect(renderRecapMarkdown(empty)).toBe('No activity in the last 7 days for project my-app. Log one with: wl "<note>"\n');
    expect(renderRecapJsonl(empty)).toBe('');
  });

  it('rejects out-of-range days', async () => {
    const storage = await createStorage();
    await expect(buildRecapView(storage, { days: 0 }, NOW)).rejects.toThrow(ValidationError);
    await expect(buildRecapView(storage, { days: 91 }, NOW)).rejects.toThrow(ValidationError);
    await expect(buildRecapView(storage, { days: 3.5 }, NOW)).rejects.toThrow(ValidationError);
  });
});
