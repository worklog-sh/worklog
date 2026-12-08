import { describe, expect, it, vi } from 'vitest';
import { ConfigError } from '../../core/config/index.js';
import { ConnectionError } from '../../storage/errors.js';
import { COMMANDS } from '../commands/index.js';
import type { CommandEntry, CommandHandler } from '../types.js';
import { createHarness } from './harness.js';

const stubEntry = (name: string, run: CommandHandler['run'] = async () => {}): CommandEntry => ({
  name,
  usage: name,
  summary: `Stub ${name}`,
  load: async () => ({ help: `help for ${name}`, options: {}, allowPositionals: false, run }),
});

describe('router', () => {
  it('prints global help listing registered commands', async () => {
    const { run } = createHarness();
    const daily = stubEntry('daily');
    for (const argv of [[], ['--help'], ['-h'], ['help']]) {
      const result = await run(argv, { commands: [...COMMANDS, daily] });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Usage: worklog <command>');
      expect(result.stdout).toContain('Stub daily');
    }
  });

  it('prints command help via --help and help <cmd>', async () => {
    const { run } = createHarness();
    expect((await run(['add', '--help'])).stdout).toContain('Usage: worklog add "<note>"');
    expect((await run(['help', 'add'])).stdout).toContain('--thread <id>');
    expect(await run(['help', 'nope'])).toMatchObject({ code: 2 });
  });

  it('prints the package version', async () => {
    const { run } = createHarness();
    for (const flag of ['--version', '-v']) {
      expect((await run([flag])).stdout).toMatch(/^\d+\.\d+\.\d+/);
    }
  });

  it('dispatches registered commands before the note fallback', async () => {
    const { run, storage } = createHarness();
    const handler = vi.fn(async () => {});
    const result = await run(['daily'], { commands: [...COMMANDS, stubEntry('daily', handler)] });
    expect(result.code).toBe(0);
    expect(handler).toHaveBeenCalledOnce();
    expect(await storage.listCheckpoints()).toEqual([]);
  });

  it('logs multi-word notes and "--" notes that start with a command name', async () => {
    const { run, storage } = createHarness();
    expect((await run(['daily standup', '-p', 'demo'])).code).toBe(0);
    expect((await run(['--', 'daily', '-p', 'demo'])).code).toBe(0);
    const summaries = (await storage.listCheckpoints()).map((checkpoint) => checkpoint.summary);
    expect(summaries.sort()).toEqual(['daily -p demo', 'daily standup']);
  });

  it('rejects reserved commands that are not registered yet', async () => {
    const { run } = createHarness();
    expect(await run(['handoff'])).toMatchObject({ code: 2, stderr: 'worklog: "handoff" is not available yet.' });
  });

  it('guards one-word typos of command names without echoing them', async () => {
    const { run, storage } = createHarness();
    const result = await run(['daly']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Did you mean "daily"?');
    expect(result.stderr).not.toContain('daly');
    expect(await storage.listCheckpoints()).toEqual([]);
  });

  it('maps errors to exit codes', async () => {
    const { run } = createHarness();
    const failing = (error: unknown) => stubEntry('boom', async () => {
      throw error;
    });
    const cases: Array<[unknown, number, string]> = [
      [new ConfigError('~/.worklogrc is not valid JSON.', '~/.worklogrc'), 1, 'worklog: ~/.worklogrc is not valid JSON.'],
      [new ConnectionError('Database unavailable.'), 1, 'worklog: Database unavailable.'],
      [new Error('secret detail'), 1, 'worklog: unexpected error (set WORKLOG_DEBUG=1 for details).'],
    ];
    for (const [error, code, stderr] of cases) {
      expect(await run(['boom'], { commands: [...COMMANDS, failing(error)] })).toMatchObject({ code, stderr });
    }
    expect(await run(['add', '--bogus'])).toMatchObject({ code: 2 });
    const dashNote = await run(['--no-verify broke the deploy']);
    expect(dashNote.code).toBe(2);
    expect(dashNote.stderr).not.toContain('broke the deploy');
    expect(await run(['boom', 'extra'], { commands: [...COMMANDS, stubEntry('boom')] }))
      .toMatchObject({ code: 2, stderr: 'worklog: "boom" does not take positional arguments.' });
  });
});
