import { describe, expect, it } from 'vitest';
import { createStorage, hoursAgo, NOW, seed } from '../../../core/views/__tests__/fixtures.js';
import { EXIT_OK, EXIT_USAGE } from '../io.js';
import { recapCommand } from '../recap.js';

const createTestIO = () => {
  let out = '';
  let err = '';
  return {
    io: {
      stdout: { write: (chunk: string) => { out += chunk; } },
      stderr: { write: (chunk: string) => { err += chunk; } },
      now: () => NOW,
    },
    stdout: () => out,
    stderr: () => err,
  };
};

describe('worklog recap command', () => {
  it('supports --week, --days, --json, and --jsonl', async () => {
    const storage = await createStorage();
    await seed(storage, { thread: 't1', title: 'Shipped', status: 'completed', type: 'completed', at: hoursAgo(24 * 2) });
    await seed(storage, { thread: 't2', title: 'Older', status: 'in_progress', at: hoursAgo(24 * 12) });

    const week = createTestIO();
    expect(await recapCommand(storage, ['--week'], week.io)).toBe(EXIT_OK);
    expect(week.stdout()).toContain('Shipped');
    expect(week.stdout()).not.toContain('Older');

    const thirty = createTestIO();
    expect(await recapCommand(storage, ['--days', '30', '--json'], thirty.io)).toBe(EXIT_OK);
    const parsed = JSON.parse(thirty.stdout());
    expect(parsed.days).toBe(30);
    expect(parsed.totals.checkpoints).toBe(2);

    const jsonl = createTestIO();
    expect(await recapCommand(storage, ['--days', '30', '--jsonl'], jsonl.io)).toBe(EXIT_OK);
    expect(jsonl.stdout().trim().split('\n')).toHaveLength(2);
  });

  it('rejects conflicting or invalid flags with exit code 2', async () => {
    const storage = await createStorage();

    for (const argv of [['--week', '--days', '14'], ['--json', '--jsonl'], ['--days', '0'], ['--days', '91'], ['--days', 'abc']]) {
      const capture = createTestIO();
      expect(await recapCommand(storage, argv, capture.io)).toBe(EXIT_USAGE);
      expect(capture.stderr()).toContain('worklog:');
    }
  });
});
