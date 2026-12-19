import { describe, expect, it } from 'vitest';
import type { Thread } from '../../storage/types.js';
import { compareForStatus, groupByProject, isStale } from '../thread-queries.js';

const thread = (id: string, overrides: Partial<Thread> = {}): Thread => ({
  id,
  projectId: 'worklog',
  title: id,
  status: 'in_progress',
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-10T00:00:00.000Z',
  ...overrides,
});

const NOW = new Date('2025-01-13T00:00:00.000Z');

describe('isStale', () => {
  it('flags in_progress threads untouched for more than three days', () => {
    expect(isStale(thread('old', { updatedAt: '2025-01-09T23:59:59.999Z' }), NOW)).toBe(true);
    expect(isStale(thread('edge', { updatedAt: '2025-01-10T00:00:00.000Z' }), NOW)).toBe(false);
  });

  it('never flags blocked or completed threads', () => {
    const updatedAt = '2024-12-01T00:00:00.000Z';
    expect(isStale(thread('blocked', { status: 'blocked', updatedAt }), NOW)).toBe(false);
    expect(isStale(thread('done', { status: 'completed', updatedAt, completedAt: updatedAt }), NOW)).toBe(false);
  });
});

describe('status ordering and grouping', () => {
  it('sorts blocked before in_progress, newest first, and groups by project ID', () => {
    const threads = [
      thread('a-old', { updatedAt: '2025-01-05T00:00:00.000Z' }),
      thread('b-blocked', { projectId: 'api', status: 'blocked' }),
      thread('a-new', { updatedAt: '2025-01-12T00:00:00.000Z' }),
      thread('a-blocked', { status: 'blocked', updatedAt: '2025-01-01T00:00:00.000Z' }),
    ];

    expect([...threads].sort(compareForStatus).map(({ id }) => id)).toEqual([
      'b-blocked',
      'a-blocked',
      'a-new',
      'a-old',
    ]);
    expect(groupByProject(threads).map(({ projectId, threads: group }) => [projectId, group.map(({ id }) => id)])).toEqual([
      ['api', ['b-blocked']],
      ['worklog', ['a-blocked', 'a-new', 'a-old']],
    ]);
  });
});
