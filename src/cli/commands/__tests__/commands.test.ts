import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createStorage, hoursAgo, NOW, seed } from '../../../core/views/__tests__/fixtures.js';
import { dailyCommand } from '../daily.js';
import { handoffCommand } from '../handoff.js';
import type { CommandIO } from '../io.js';
import { readCommand } from '../read.js';
import { statusCommand } from '../status.js';

const capture = (cwd = '/nowhere') => {
  const out: string[] = [];
  const err: string[] = [];
  const io: CommandIO & { readFile: () => null } = {
    stdout: { write: (chunk: string) => out.push(chunk) },
    stderr: { write: (chunk: string) => err.push(chunk) },
    now: () => NOW,
    cwd,
    readFile: () => null,
  };
  return { io, out: () => out.join(''), err: () => err.join('') };
};

const seeded = async () => {
  const storage = await createStorage();
  await seed(storage, { thread: 'wl-blocked', type: 'blocked', summary: 'Blocked work', nextStep: 'Unblock it', at: hoursAgo(2) });
  await seed(storage, { thread: 'wl-progress', at: hoursAgo(1) });
  await seed(storage, { thread: 'wl-done', type: 'completed', at: hoursAgo(3) });
  return storage;
};

describe('readCommand', () => {
  it('applies --active, --limit, and --jsonl', async () => {
    const { io, out } = capture();
    expect(await readCommand(await seeded(), ['--active', '--limit', '1', '--jsonl'], io)).toBe(0);
    const lines = out().trimEnd().split('\n').map((line) => JSON.parse(line));
    expect(lines.map(({ id }) => id)).toEqual(['wl-progress']);
  });

  it('applies --status with --json', async () => {
    const { io, out } = capture();
    expect(await readCommand(await seeded(), ['--status', 'completed', '--json'], io)).toBe(0);
    expect(JSON.parse(out()).threads.map(({ id }: { id: string }) => id)).toEqual(['wl-done']);
  });

  it.each([
    [['--active', '--status', 'blocked']],
    [['--json', '--jsonl']],
    [['--status', 'done']],
    [['--limit', '0']],
    [['--limit', 'abc']],
    [['--bogus']],
    [['positional']],
    [['--project', '!!!']],
  ])('exits 2 on usage error %j', async (argv) => {
    const { io, out, err } = capture();
    expect(await readCommand(await seeded(), argv, io)).toBe(2);
    expect(out()).toBe('');
    expect(err()).toMatch(/^worklog: /);
  });

  it('shows archived threads only with --include-archived', async () => {
    const storage = await seeded();
    await seed(storage, { thread: 'wl-ancient', type: 'completed', at: hoursAgo(24 * 30) });
    await storage.archiveCompletedThreads(hoursAgo(24 * 14), NOW.toISOString());

    const hidden = capture();
    expect(await readCommand(storage, ['--status', 'completed'], hidden.io)).toBe(0);
    expect(hidden.out()).not.toContain('wl-ancie');

    const shown = capture();
    expect(await readCommand(storage, ['--status', 'completed', '--include-archived'], shown.io)).toBe(0);
    expect(shown.out()).toContain('[completed] [archived] worklog · Title wl-ancient');
  });

  it('exits 1 with known projects for an unknown --project', async () => {
    const { io, err } = capture();
    expect(await readCommand(await seeded(), ['--project', 'nope'], io)).toBe(1);
    expect(err()).toBe('worklog: Unknown project "nope". Known projects: worklog.\n');
  });
});

describe('statusCommand', () => {
  it('prints live status Markdown by default and JSON with --json', async () => {
    const storage = await seeded();
    const markdown = capture();
    expect(await statusCommand(storage, [], markdown.io)).toBe(0);
    expect(markdown.out()).toMatch(/^# WorkLog status · 2026-12-08 · 1 blocked · 1 in progress · 0 stale\n## worklog\n- \[BLOCKED\]/);

    const json = capture();
    expect(await statusCommand(storage, ['--json', '--project', 'worklog'], json.io)).toBe(0);
    expect(JSON.parse(json.out())).toMatchObject({ kind: 'status', projectId: 'worklog', totals: { blocked: 1, inProgress: 1 } });
  });

  it('exits 1 for an unknown project and 2 on invalid flags', async () => {
    expect(await statusCommand(await seeded(), ['--project', 'nope'], capture().io)).toBe(1);
    expect(await statusCommand(await seeded(), ['--bogus'], capture().io)).toBe(2);
  });
});

describe('dailyCommand', () => {
  it('prints standup Markdown by default and JSON with --json', async () => {
    const storage = await seeded();
    const markdown = capture();
    expect(await dailyCommand(storage, [], markdown.io)).toBe(0);
    expect(markdown.out()).toMatch(/^# Daily standup · 2026-12-08 · since 2026-12-07 · 1 done · 1 in progress · 1 blocked\n## Done\n- \[COMPLETED\]/);
    expect(markdown.out()).toContain('## In progress');
    expect(markdown.out()).toContain('## Blocked');

    const json = capture();
    expect(await dailyCommand(storage, ['--json', '--project', 'worklog', '--days', '2'], json.io)).toBe(0);
    expect(JSON.parse(json.out())).toMatchObject({
      kind: 'daily',
      windowMode: 'days',
      days: 2,
      projectId: 'worklog',
      totals: { completed: 1, inProgress: 1, blocked: 1 },
    });
  });

  it('exits 1 for an unknown project and 2 for invalid --days', async () => {
    expect(await dailyCommand(await seeded(), ['--project', 'nope'], capture().io)).toBe(1);
    expect(await dailyCommand(await seeded(), ['--days', '0'], capture().io)).toBe(2);
    expect(await dailyCommand(await seeded(), ['--days', '91'], capture().io)).toBe(2);
    expect(await dailyCommand(await seeded(), ['--days', 'abc'], capture().io)).toBe(2);
  });
});

describe('handoffCommand', () => {
  it('prints bare Markdown for the newest open thread by default', async () => {
    const { io, out } = capture();
    expect(await handoffCommand(await seeded(), [], io)).toBe(0);
    expect(out()).toMatch(/^## WorkLog handoff: Title wl-progress\n/);
  });

  it('prints JSON with the Markdown embedded', async () => {
    const { io, out } = capture();
    expect(await handoffCommand(await seeded(), ['--thread', 'wl-blocked', '--json', '--limit', '3'], io)).toBe(0);
    const view = JSON.parse(out());
    expect(view.thread).toMatchObject({ id: 'wl-blocked', nextStep: 'Unblock it' });
    expect(view.markdown).toContain('### Next step\nUnblock it\n');
  });

  it('targets --project and the project inferred from cwd', async () => {
    const storage = await seeded();
    await seed(storage, { thread: 'api-open', project: 'api', at: hoursAgo(5) });

    const explicit = capture();
    expect(await handoffCommand(storage, ['--project', 'API'], explicit.io)).toBe(0);
    expect(explicit.out()).toContain('- Thread: api-open\n');

    const inferred = capture(path.resolve('/repos/api'));
    expect(await handoffCommand(storage, [], inferred.io)).toBe(0);
    expect(inferred.out()).toContain('- Thread: api-open\n');
    expect(await handoffCommand(storage, ['--project', 'nope'], capture().io)).toBe(1);
  });

  it('exits 2 for conflicting targets and 1 for a missing thread', async () => {
    const storage = await seeded();
    expect(await handoffCommand(storage, ['--thread', 'a', '--project', 'b'], capture().io)).toBe(2);
    expect(await handoffCommand(storage, ['--limit', '21'], capture().io)).toBe(2);
    expect(await handoffCommand(storage, ['--thread', 'missing'], capture().io)).toBe(1);
  });
});
