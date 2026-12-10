import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../../storage/errors.js';
import { buildReadView } from '../read-view.js';
import { renderJson, renderJsonl, renderReadMarkdown } from '../format.js';
import { UnknownProjectError } from '../project.js';
import { createStorage, hoursAgo, NOW, seed } from './fixtures.js';

const seeded = async () => {
  const storage = await createStorage();
  await seed(storage, { thread: 'wl-blocked', status: 'blocked', type: 'blocked', summary: 'Spool replay drops rows', nextStep: 'Add retry', at: hoursAgo(5) });
  await seed(storage, { thread: 'wl-progress', summary: 'Drafting views', at: hoursAgo(2) });
  await seed(storage, { thread: 'api-done', project: 'api', type: 'completed', at: hoursAgo(1) });
  await seed(storage, { thread: 'api-old', project: 'api', type: 'completed', at: hoursAgo(24 * 30) });
  await storage.archiveCompletedThreads(hoursAgo(24 * 14), NOW.toISOString());
  await storage.addProjectAlias('worklog-cli', 'worklog', hoursAgo(1));
  return storage;
};

describe('buildReadView', () => {
  it('returns all non-archived threads newest first by default', async () => {
    const view = await buildReadView(await seeded(), {}, NOW);
    expect(view.threads.map(({ id }) => id)).toEqual(['api-done', 'wl-progress', 'wl-blocked']);
    expect(view).toMatchObject({ limit: 20, truncated: false, includeArchived: false, projectId: null });
  });

  it('includes archived threads only when asked', async () => {
    const view = await buildReadView(await seeded(), { includeArchived: true }, NOW);
    expect(view.threads.map(({ id }) => id)).toContain('api-old');
    expect(view.threads.find(({ id }) => id === 'api-old')?.archived).toBe(true);
  });

  it('filters by statuses and by normalized project or alias', async () => {
    const storage = await seeded();
    const active = await buildReadView(storage, { statuses: ['in_progress', 'blocked'] }, NOW);
    expect(active.threads.map(({ id }) => id)).toEqual(['wl-progress', 'wl-blocked']);
    const blocked = await buildReadView(storage, { statuses: ['blocked'], project: 'git@github.com:me/WorkLog.git' }, NOW);
    expect(blocked.threads.map(({ id }) => id)).toEqual(['wl-blocked']);
    const alias = await buildReadView(storage, { project: 'WorkLog-CLI' }, NOW);
    expect(alias.projectId).toBe('worklog');
  });

  it('limits results and reports truncation', async () => {
    const view = await buildReadView(await seeded(), { limit: 2 }, NOW);
    expect(view.threads).toHaveLength(2);
    expect(view.truncated).toBe(true);
    expect(renderReadMarkdown(view)).toContain('_More threads match; raise --limit._');
  });

  it('rejects unknown projects and bad limits', async () => {
    const storage = await seeded();
    await expect(buildReadView(storage, { project: 'nope' }, NOW)).rejects.toThrow(UnknownProjectError);
    await expect(buildReadView(storage, { limit: 0 }, NOW)).rejects.toThrow(ValidationError);
    await expect(buildReadView(storage, { limit: 1001 }, NOW)).rejects.toThrow(ValidationError);
  });
});

describe('read formatting', () => {
  it('renders compact Markdown and omits missing next steps', async () => {
    const view = await buildReadView(await seeded(), { statuses: ['in_progress', 'blocked'], project: 'worklog' }, NOW);
    const markdown = renderReadMarkdown(view);
    expect(markdown).toBe([
      '# WorkLog read · 2 threads · status: in_progress,blocked · project: worklog',
      '- [in_progress] worklog · Title wl-progress · 2026-12-08 10:00Z · wl-progr',
      '  summary: Drafting views',
      '- [blocked] worklog · Title wl-blocked · 2026-12-08 07:00Z · wl-block',
      '  summary: Spool replay drops rows',
      '  next: Add retry',
      '',
    ].join('\n'));
    expect(markdown).not.toContain('null');
    expect(markdown).not.toContain('undefined');
  });

  it('renders an empty state', async () => {
    const view = await buildReadView(await createStorage(), { statuses: ['blocked'] }, NOW);
    expect(renderReadMarkdown(view)).toBe('No threads match (status: blocked).\n');
    expect(renderJsonl(view)).toBe('');
  });

  it('renders deterministic JSON and JSONL with nulls for missing fields', async () => {
    const view = await buildReadView(await seeded(), { statuses: ['in_progress'] }, NOW);
    const json = renderJson(view);
    expect(json).toBe(renderJson(await buildReadView(await seeded(), { statuses: ['in_progress'] }, NOW)));
    expect(Object.keys(JSON.parse(json).threads[0])).toEqual([
      'id', 'projectId', 'projectName', 'title', 'status', 'active', 'branch', 'summary', 'nextStep', 'updatedAt', 'archived', 'stale',
    ]);
    const lines = renderJsonl(view).trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ id: 'wl-progress', nextStep: null, branch: null });
  });

  it('falls back to latestSummary or (untitled) when a legacy thread has a blank title', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 'legacy-1', title: 'Placeholder', summary: 'Migrated note', at: hoursAgo(1) });
    // Simulate a legacy row whose stored title is empty.
    const rawThread = await storage.getThreadById('legacy-1');
    const stubStorage = {
      findProject: (key: string) => storage.findProject(key),
      listProjects: () => storage.listProjects(),
      getThreadById: (id: string) => storage.getThreadById(id),
      listCheckpoints: () => storage.listCheckpoints(),
      listThreads: async () => (rawThread === null ? [] : [{ ...rawThread, title: '' }]),
    };

    const view = await buildReadView(stubStorage, {}, NOW);
    expect(view.threads[0]?.title).toBe('Migrated note');
  });
});
