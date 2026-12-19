import { afterEach, describe, expect, it } from 'vitest';
import type { StorageAdapter } from '../../../storage/adapter.js';
import { buildDailyView } from '../daily-view.js';
import { renderJson } from '../format.js';
import { buildHandoffView } from '../handoff-view.js';
import { buildReadView } from '../read-view.js';
import { buildStatusView } from '../status-view.js';
import { createStorage, hoursAgo, NOW, seed } from './fixtures.js';

const opened: StorageAdapter[] = [];

const scenario = async (type: 'memory' | 'sqlite'): Promise<string[]> => {
  const storage = await createStorage(type);
  opened.push(storage);
  await seed(storage, { thread: 'wl-blocked', type: 'blocked', summary: 'Blocked', nextStep: 'Unblock', branch: 'fix/x', at: hoursAgo(80), id: 'c1' });
  await seed(storage, { thread: 'wl-blocked', type: 'decision', summary: 'Decided', at: hoursAgo(79), id: 'c2' });
  await seed(storage, { thread: 'wl-stale', at: hoursAgo(73), id: 'c3' });
  await seed(storage, { thread: 'api-done', project: 'api', type: 'completed', at: hoursAgo(1), id: 'c4' });
  await seed(storage, { thread: 'api-old', project: 'api', type: 'completed', at: hoursAgo(24 * 30), id: 'c5' });
  await storage.archiveCompletedThreads(hoursAgo(24 * 14), NOW.toISOString());

  return [
    renderJson(await buildReadView(storage, {}, NOW)),
    renderJson(await buildReadView(storage, { includeArchived: true, limit: 2 }, NOW)),
    renderJson(await buildStatusView(storage, {}, NOW)),
    renderJson(await buildDailyView(storage, {}, NOW)),
    renderJson(await buildHandoffView(storage, { project: 'worklog' }, {}, NOW)),
  ];
};

// Views only see the StorageAdapter contract, so both adapters must render identical output.
describe('adapter parity', () => {
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((storage) => storage.close()));
  });

  it('renders the same views from SQLite and in-memory storage', async () => {
    expect(await scenario('sqlite')).toEqual(await scenario('memory'));
  });
});
