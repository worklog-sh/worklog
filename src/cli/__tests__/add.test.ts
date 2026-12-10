import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatConfirmation } from '../commands/add.js';
import { createHarness, TEST_CONFIG } from './harness.js';

let outside: string;

beforeEach(() => {
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-add-'));
});

afterEach(() => {
  fs.rmSync(outside, { recursive: true, force: true });
});

describe('add', () => {
  it('logs a manual in_progress checkpoint with flags and short forms', async () => {
    const { run, storage } = createHarness();
    const first = await run(['add', 'Drafted the spec', '-p', 'Demo App', '-n', 'Review it']);
    expect(first).toMatchObject({ code: 0, stdout: '[demo-app] (in_progress) Logged checkpoint: Drafted the spec (new thread)' });

    const second = await run(['Blocked on review', '--project', 'demo-app', '--status', 'blocked']);
    expect(second.stdout).toBe('[demo-app] (blocked) Logged checkpoint: Blocked on review');

    const [thread] = await storage.listThreads();
    expect(thread).toMatchObject({ projectId: 'demo-app', status: 'blocked' });
    const checkpoints = await storage.listCheckpoints({ order: 'asc' });
    expect(checkpoints.map((checkpoint) => [checkpoint.source, checkpoint.type, checkpoint.nextStep]))
      .toEqual([['manual', 'progress', 'Review it'], ['manual', 'blocked', undefined]]);
  });

  it('appends to an explicit thread and reports unknown threads', async () => {
    const { run, storage } = createHarness();
    await run(['First', '-p', 'demo']);
    const [thread] = await storage.listThreads();
    expect((await run(['Done', '-t', thread?.id ?? '', '-s', 'completed'])).stdout)
      .toBe('[demo] (completed) Logged checkpoint: Done');
    expect(await run(['x', '-t', 'missing'])).toMatchObject({ code: 1, stderr: 'worklog: thread "missing" was not found.' });
  });

  it('redacts before storing and in the confirmation line', async () => {
    const { run, storage } = createHarness();
    const result = await run(['Rotated token=abc123secret', '-p', 'demo', '-n', 'Bearer xyz.secret']);
    expect(result.stdout).not.toContain('abc123secret');
    const [checkpoint] = await storage.listCheckpoints();
    expect(checkpoint?.summary).not.toContain('abc123secret');
    expect(checkpoint?.nextStep).not.toContain('xyz.secret');
  });

  it('uses defaultProject outside Git, then the folder name', async () => {
    const withDefault = createHarness({ ...TEST_CONFIG, defaultProject: 'Notes' });
    expect((await withDefault.run(['Meeting'], { cwd: outside })).stdout).toMatch(/^\[notes\]/);

    const plain = createHarness();
    const folderKey = path.basename(outside).toLowerCase();
    expect((await plain.run(['Meeting'], { cwd: outside })).stdout).toMatch(new RegExp(`^\\[${folderKey}\\]`));
  });

  it.each([
    [['add'], 'worklog: A note is required: wl "<note>"'],
    [['add', '   '], 'worklog: A note is required: wl "<note>"'],
    [['x', '-s', 'done'], 'worklog: --status must be one of: in_progress, blocked, completed.'],
    [['x', '-n', ' '], 'worklog: --next cannot be empty.'],
    [['x', '-p', '!!!'], 'worklog: --project must contain at least one ASCII letter or digit.'],
    [['x', '-p', 'a', '-t', 'b'], 'worklog: --thread and --project cannot be used together.'],
  ])('rejects invalid usage %j', async (argv, stderr) => {
    const { run, storage } = createHarness();
    expect(await run(argv, { cwd: outside })).toMatchObject({ code: 2, stderr });
    expect(await storage.listCheckpoints()).toEqual([]);
  });

  it('formats a one-line, truncated confirmation', () => {
    const line = formatConfirmation({
      thread: { id: 't', projectId: 'demo', title: 't', status: 'in_progress', createdAt: '', updatedAt: '' },
      checkpoint: { id: 'c', threadId: 't', source: 'manual', type: 'progress', summary: `line one\n${'x'.repeat(100)}`, createdAt: '' },
      threadCreated: false,
      reopened: true,
      activeThreadCleared: false,
    });
    expect(line).not.toContain('\n');
    expect(line).toMatch(/^\[demo\] \(in_progress\) Logged checkpoint: line one x+\.\.\. \(reopened\)$/);
    expect(line.length).toBeLessThan(140);
  });
});
