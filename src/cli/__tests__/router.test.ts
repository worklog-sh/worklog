import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { ConfigError } from '../../core/config/index.js';
import { STAR_PROMPT_LINE, writeNudgeStateAtomic } from '../../core/nudges/index.js';
import { noticeMarkerPath } from '../../core/telemetry/index.js';
import { UPDATE_CACHE_FILE_NAME } from '../../core/updates/index.js';
import { ConnectionError } from '../../storage/errors.js';
import { COMMANDS } from '../commands/index.js';
import { RESERVED_COMMANDS } from '../router.js';
import type { CommandEntry, CommandHandler } from '../types.js';
import { TEST_CONFIG, createHarness } from './harness.js';

const stubEntry = (name: string, run: CommandHandler['run'] = async () => {}): CommandEntry => ({
  name,
  usage: name,
  summary: `Stub ${name}`,
  load: async () => ({ help: `help for ${name}`, options: {}, allowPositionals: false, run }),
});

describe('router', () => {
  it('prints global help for --help, -h, and help', async () => {
    const { run } = createHarness();
    const extra = stubEntry('sync');
    for (const argv of [['--help'], ['-h'], ['help']]) {
      const result = await run(argv, { commands: [...COMMANDS, extra] });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Usage: worklog <command>');
      expect(result.stdout).toContain('Stub sync');
    }
  });

  it('runs status when invoked with no arguments (bare wl shortcut)', async () => {
    const { run } = createHarness();
    await run(['Ship views', '-p', 'worklog', '-n', 'Wire CLI']);

    const bare = await run([]);
    expect(bare.code).toBe(0);
    expect(bare.stdout).toContain('# WorkLog status');
    expect(bare.stdout).toContain('## worklog');

    const barePlain = await run(['--plain']);
    expect(barePlain.code).toBe(0);
    expect(barePlain.stdout).toContain('# WorkLog status');

    const bareNoColor = await run(['--no-color']);
    expect(bareNoColor.code).toBe(0);
    expect(bareNoColor.stdout).toContain('# WorkLog status');

    const bareColor = await run(['--color']);
    expect(bareColor.code).toBe(0);
    expect(bareColor.stdout).toMatch(/\x1b\[[0-9;]*m/);
    expect(stripVTControlCharacters(bareColor.stdout)).toContain('WorkLog_ status');

    // Falls back to global help if a custom command registry omits status.
    const helpFallback = await run([], { commands: [stubEntry('sync')] });
    expect(helpFallback.code).toBe(0);
    expect(helpFallback.stdout).toContain('Usage: worklog <command>');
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
    const result = await run(['customcmd'], { commands: [...COMMANDS, stubEntry('customcmd', handler)] });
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

  it('removes mcp and cloud from reserved commands and registers both in help', async () => {
    const { run } = createHarness();
    expect(RESERVED_COMMANDS).not.toContain('mcp');
    expect(RESERVED_COMMANDS).not.toContain('cloud');
    expect((await run(['--help'])).stdout).toContain('mcp [--db <path>]');
    expect((await run(['--help'])).stdout).toContain('cloud [--open] [--json]');
    expect((await run(['mcp', '--help'])).stdout).toContain('Usage: worklog mcp [options]');
    expect((await run(['help', 'mcp'])).stdout).toContain('JSON-RPC 2.0');
    expect((await run(['cloud', '--help'])).stdout).toContain('Usage: worklog cloud [options]');
    expect((await run(['help', 'cloud'])).stdout).toContain('WORKLOG_CLOUD_URL');
  });

  it('dispatches recap, telemetry, feedback, and cloud through the default registry', async () => {
    const { run } = createHarness();
    expect((await run(['recap', '--week'])).code).toBe(0);
    expect((await run(['telemetry', 'status'])).stdout).toContain('Collected fields:');
    const feedback = await run(['feedback', '--bug', '--no-open']);
    expect(feedback.code).toBe(0);
    expect(feedback.stdout).toContain('https://github.com/worklog-sh/worklog/issues/new?');
    const cloud = await run(['cloud', '--json']);
    expect(cloud.code).toBe(0);
    expect(JSON.parse(cloud.stdout)).toMatchObject({ tier: 'cloud', status: 'waitlist' });
    const cloudConfigured = await run(['cloud', '--json'], {
      services: {
        loadConfig: () => ({
          ...TEST_CONFIG,
          syncUrl: 'https://sync.example.test',
          syncToken: 'wl_sync_router_secret_1234',
        }),
      },
    });
    expect(cloudConfigured.code).toBe(0);
    expect(cloudConfigured.stdout).not.toContain('wl_sync_router_secret_1234');
    expect(JSON.parse(cloudConfigured.stdout)).toMatchObject({
      tier: 'cloud',
      status: 'waitlist',
      sync: {
        configured: true,
        state: 'configured',
        command: 'wl sync',
        syncUrl: 'https://sync.example.test',
        tokenSource: 'env',
        autoSync: false,
      },
    });
    expect(await run(['cloud', 'unexpected'])).toMatchObject({
      code: 2,
      stderr: 'worklog: "cloud" does not take positional arguments.',
    });
    expect(await run(['cloud'], { env: { WORKLOG_CLOUD_URL: 'file:///etc/passwd' } })).toMatchObject({
      code: 2,
      stderr: 'worklog: WORKLOG_CLOUD_URL must use http or https.',
    });
  });

  it('dispatches read, status, daily, and handoff through the default registry', async () => {
    const { run } = createHarness();
    expect((await run(['read', '--help'])).stdout).toContain('Usage: worklog read');
    expect((await run(['status', '--help'])).stdout).toContain('Usage: worklog status');
    expect((await run(['daily', '--help'])).stdout).toContain('Usage: worklog daily');
    expect((await run(['help', 'handoff'])).stdout).toContain('Usage: worklog handoff');

    expect(await run(['read', '--jsonl'])).toEqual({ code: 0, stdout: '', stderr: '' });
    await run(['Ship views', '-p', 'worklog', '-n', 'Wire CLI']);

    const readJsonl = await run(['read', '--active', '--jsonl']);
    expect(readJsonl.code).toBe(0);
    expect(JSON.parse(readJsonl.stdout)).toMatchObject({ projectId: 'worklog', status: 'in_progress', nextStep: 'Wire CLI' });

    const status = await run(['status']);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain('# WorkLog status');
    expect(status.stdout).toContain('## worklog');

    const daily = await run(['daily']);
    expect(daily.code).toBe(0);
    expect(daily.stdout).toContain('# Daily standup');
    expect(daily.stdout).toContain('## In progress');

    const handoff = await run(['handoff', '-p', 'worklog']);
    expect(handoff.code).toBe(0);
    expect(handoff.stdout).toContain('### Next step\nWire CLI');

    expect(await run(['read', '--project', 'nope'])).toMatchObject({ code: 1 });
    expect(await run(['read', '--active', '--status', 'blocked'])).toMatchObject({ code: 2 });
    expect(await run(['handoff', '-t', 'missing'])).toMatchObject({ code: 1 });
    expect(await run(['handoff', '-t', 'a', '-p', 'b'])).toMatchObject({ code: 2 });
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

  it('shows the one-time star nudge on stderr after 5 active days and emits star_prompt telemetry only when shown', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-router-nudge-'));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      // Pre-mark telemetry notice as shown so it does not suppress the star nudge.
      const marker = noticeMarkerPath(homeDir);
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, '1\n', 'utf8');

      // Seed 4 clearly past days so wall-clock today is always day 5.
      const statePath = path.join(homeDir, '.worklog', 'nudge-state.json');
      writeNudgeStateAtomic(statePath, {
        activeDays: ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04'],
        starPromptShownAt: null,
      });

      const env = {
        WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events',
        NO_UPDATE_NOTIFIER: '1',
      };
      const { run } = createHarness({
        ...TEST_CONFIG,
        telemetryEnabled: true,
        starPromptEnabled: true,
      });

      // Structured JSON output suppresses display even on day 5.
      const jsonRun = await run(['status', '--json'], { homeDir, env, isStderrTTY: true });
      expect(jsonRun.code).toBe(0);
      expect(jsonRun.stderr).toBe('');
      expect(JSON.parse(jsonRun.stdout)).toMatchObject({ projects: [] });

      // First eligible interactive run shows the star nudge on stderr (never stdout) and emits star_prompt telemetry.
      const firstInteractive = await run(['status'], { homeDir, env, isStderrTTY: true });
      expect(firstInteractive.code).toBe(0);
      expect(firstInteractive.stdout).not.toContain(STAR_PROMPT_LINE);
      expect(stripVTControlCharacters(firstInteractive.stderr)).toContain(STAR_PROMPT_LINE);

      // Second interactive run never shows the star nudge again.
      const secondInteractive = await run(['status'], { homeDir, env, isStderrTTY: true });
      expect(secondInteractive.code).toBe(0);
      expect(secondInteractive.stderr).toBe('');

      const sentCommands = fetchSpy.mock.calls.map(([, init]) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { command?: string } : {};
        return body.command;
      });
      expect(sentCommands.filter((cmd) => cmd === 'star_prompt')).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it('does not stack the star nudge with a first-run telemetry notice on the same invocation', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-router-nudge-stack-'));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const statePath = path.join(homeDir, '.worklog', 'nudge-state.json');
      writeNudgeStateAtomic(statePath, {
        activeDays: ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04', '2020-01-05'],
        starPromptShownAt: null,
      });

      const env = {
        WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events',
        NO_UPDATE_NOTIFIER: '1',
      };
      const { run } = createHarness({
        ...TEST_CONFIG,
        telemetryEnabled: true,
        starPromptEnabled: true,
      });

      // Telemetry notice prints on this run, so star nudge defers to the next run.
      const first = await run(['status'], { homeDir, env, isStderrTTY: true });
      expect(first.code).toBe(0);
      expect(stripVTControlCharacters(first.stderr)).toContain('WorkLog collects anonymous command counts');
      expect(stripVTControlCharacters(first.stderr)).not.toContain(STAR_PROMPT_LINE);

      const second = await run(['status'], { homeDir, env, isStderrTTY: true });
      expect(second.code).toBe(0);
      expect(stripVTControlCharacters(second.stderr)).toContain(STAR_PROMPT_LINE);
    } finally {
      fetchSpy.mockRestore();
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it('does not stack the star nudge with an update-available banner on the same invocation', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-router-nudge-update-'));
    try {
      const worklogDir = path.join(homeDir, '.worklog');
      fs.mkdirSync(worklogDir, { recursive: true });
      fs.writeFileSync(
        path.join(worklogDir, UPDATE_CACHE_FILE_NAME),
        JSON.stringify({
          lastCheckedAt: Date.now(),
          lastAttemptAt: Date.now(),
          latestVersion: '99.0.0',
          lastNotifiedAt: null,
          lastNotifiedVersion: null,
          lastMcpNotifiedAt: null,
          lastMcpNotifiedVersion: null,
        }),
        'utf8',
      );
      writeNudgeStateAtomic(path.join(worklogDir, 'nudge-state.json'), {
        activeDays: ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04', '2020-01-05'],
        starPromptShownAt: null,
      });

      const { run } = createHarness({
        ...TEST_CONFIG,
        telemetryEnabled: false,
        updateCheckEnabled: true,
        starPromptEnabled: true,
      });

      // Update banner prints on first run, so star nudge defers to the next run.
      const first = await run(['status'], { homeDir, env: {}, isStderrTTY: true });
      expect(first.code).toBe(0);
      expect(stripVTControlCharacters(first.stderr)).toContain('99.0.0');
      expect(stripVTControlCharacters(first.stderr)).not.toContain(STAR_PROMPT_LINE);

      const second = await run(['status'], { homeDir, env: {}, isStderrTTY: true });
      expect(second.code).toBe(0);
      expect(stripVTControlCharacters(second.stderr)).toContain(STAR_PROMPT_LINE);
    } finally {
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });
});
