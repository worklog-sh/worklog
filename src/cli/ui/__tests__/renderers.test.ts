import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';
import { TELEMETRY_NOTICE_LINE, type DailyView, type RecapView, type StatusView } from '../../../core/index.js';
import type { InitResult } from '../../../init/types.js';
import { COMMANDS } from '../../commands/index.js';
import { globalHelp } from '../../help.js';
import { runCli } from '../../router.js';
import { createHarness, TEST_CONFIG } from '../../__tests__/harness.js';
import {
  renderDailyStyled,
  renderHandoffStyled,
  renderInitStyled,
  renderRecapStyled,
  renderStatusStyled,
} from '../renderers.js';
import { createTheme } from '../theme.js';

const NOW = new Date('2026-12-08T12:00:00.000Z');
const TTY_THEME = createTheme({
  stream: { isTTY: true },
  env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color' },
  platform: 'darwin',
  columns: 100,
});
const ASCII_STYLED_THEME = createTheme({
  stream: { isTTY: true },
  env: { LANG: 'C', TERM: 'xterm-256color' },
  platform: 'linux',
  columns: 100,
});

describe('styled TTY renderers', () => {
  it('renders wl status with dynamic counts, aligned status columns, indented Next:, and calm empty state', () => {
    const view: StatusView = {
      kind: 'status',
      generatedAt: NOW.toISOString(),
      staleAfterHours: 72,
      projectId: null,
      totals: { blocked: 1, inProgress: 2, stale: 1 },
      projects: [
        {
          projectId: 'payments-api',
          projectName: 'payments-api',
          threads: [
            {
              id: 'a4f91c22-0000-0000-0000-000000000001',
              projectId: 'payments-api',
              projectName: 'payments-api',
              title: 'Stripe webhook retry',
              status: 'blocked',
              active: true,
              branch: 'feat/webhooks',
              summary: 'Waiting on key',
              nextStep: 'Rotate [REDACTED] secret',
              updatedAt: '2026-12-08T10:00:00.000Z',
              archived: false,
              stale: false,
            },
            {
              id: 'b7d20133-0000-0000-0000-000000000002',
              projectId: 'payments-api',
              projectName: 'payments-api',
              title: 'Legacy invoice backfill',
              status: 'in_progress',
              active: false,
              branch: null,
              summary: 'Paused',
              nextStep: null,
              updatedAt: '2026-12-03T12:00:00.000Z',
              archived: false,
              stale: true,
            },
          ],
        },
      ],
    };

    const rendered = renderStatusStyled(view, NOW, TTY_THEME);
    const plain = stripVTControlCharacters(rendered);
    expect(rendered).toMatch(/\x1b\[[0-9;]*m/);
    expect(plain).toContain('WorkLog_ status  (1 project • 1 blocked • 1 stale)');
    expect(plain).toContain('● BLOCKED');
    expect(plain).toContain('● STALE');
    expect(plain).toContain('↳ Next: Rotate [REDACTED] secret');
    expect(rendered).toMatch(/\x1b\[33m\[REDACTED\]\x1b\[39m/);

    // Verify Next: is aligned underneath the title column.
    const lines = plain.split('\n');
    const blockedLine = lines.find((line) => line.includes('Stripe webhook retry')) ?? '';
    const nextLine = lines.find((line) => line.includes('↳ Next:')) ?? '';
    expect(nextLine.indexOf('↳')).toBe(blockedLine.indexOf('Stripe webhook retry'));

    // Zero blocked/stale counts are omitted cleanly; empty state shows dimmed wl start hint.
    const emptyView: StatusView = { ...view, totals: { blocked: 0, inProgress: 0, stale: 0 }, projects: [] };
    const emptyPlain = stripVTControlCharacters(renderStatusStyled(emptyView, NOW, TTY_THEME));
    expect(emptyPlain).toContain('WorkLog_ status  (0 projects)');
    expect(emptyPlain).not.toContain('0 blocked');
    expect(emptyPlain).toContain('wl start "<title>"');
  });

  it('renders wl daily standup with Done, In progress, and Blocked sections and calm empty state', () => {
    const view: DailyView = {
      kind: 'daily',
      generatedAt: NOW.toISOString(),
      since: '2026-12-07T00:00:00.000Z',
      windowMode: 'last_active_day',
      days: null,
      projectId: null,
      totals: { completed: 1, inProgress: 1, blocked: 1 },
      completed: [
        {
          id: 'c1111111-0000-0000-0000-000000000001',
          projectId: 'docs-site',
          projectName: 'docs-site',
          title: 'Ship v0.1 release',
          status: 'completed',
          active: false,
          branch: 'main',
          summary: 'Published changelog',
          nextStep: null,
          updatedAt: '2026-12-07T18:00:00.000Z',
          completedAt: '2026-12-07T18:00:00.000Z',
          archived: false,
          stale: false,
        },
      ],
      inProgress: [
        {
          id: 'b7d20133-0000-0000-0000-000000000002',
          projectId: 'payments-api',
          projectName: 'payments-api',
          title: 'OAuth PKCE flow',
          status: 'in_progress',
          active: false,
          branch: 'feat/oauth',
          summary: 'Added verifier',
          nextStep: 'Wire callback',
          updatedAt: '2026-12-08T10:00:00.000Z',
          archived: false,
          stale: false,
        },
      ],
      blocked: [
        {
          id: 'a4f91c22-0000-0000-0000-000000000001',
          projectId: 'payments-api',
          projectName: 'payments-api',
          title: 'Stripe webhook retry',
          status: 'blocked',
          active: true,
          branch: 'feat/webhooks',
          summary: 'Waiting on key',
          nextStep: 'Rotate [REDACTED] secret',
          updatedAt: '2026-12-05T10:00:00.000Z',
          archived: false,
          stale: false,
        },
      ],
    };

    const rendered = renderDailyStyled(view, NOW, TTY_THEME);
    const plain = stripVTControlCharacters(rendered);
    expect(rendered).toMatch(/\x1b\[[0-9;]*m/);
    expect(plain).toContain('WorkLog_ daily  (since 2026-12-07)');
    expect(plain).toContain('1 done • 1 in progress • 1 blocked');
    expect(plain).toContain('Done ─');
    expect(plain).toContain('✔ Ship v0.1 release');
    expect(plain).toContain('Published changelog');
    expect(plain).toContain('In progress ─');
    expect(plain).toContain('● IN PROGRESS');
    expect(plain).toContain('Blocked ─');
    expect(plain).toContain('● BLOCKED');
    expect(plain).toContain('↳ Next: Rotate [REDACTED] secret');
    expect(rendered).toMatch(/\x1b\[33m\[REDACTED\]\x1b\[39m/);

    const lines = plain.split('\n');
    const blockedLine = lines.find((line) => line.includes('Stripe webhook retry')) ?? '';
    const nextLine = lines.find((line) => line.includes('↳ Next: Rotate')) ?? '';
    expect(nextLine.indexOf('↳')).toBe(blockedLine.indexOf('Stripe webhook retry'));

    const daysPlain = stripVTControlCharacters(
      renderDailyStyled({ ...view, windowMode: 'days', days: 2 }, NOW, TTY_THEME),
    );
    expect(daysPlain).toContain('WorkLog_ daily  (last 2 days)');

    const emptyView: DailyView = {
      ...view,
      totals: { completed: 0, inProgress: 0, blocked: 0 },
      completed: [],
      inProgress: [],
      blocked: [],
    };
    const emptyPlain = stripVTControlCharacters(renderDailyStyled(emptyView, NOW, TTY_THEME));
    expect(emptyPlain).toContain('WorkLog_ daily  (since 2026-12-07)');
    expect(emptyPlain).toContain('No recent activity or blockers');
  });

  it('renders wl recap with dimmed tally strip and Completed/Active dividers (Unicode & ASCII)', () => {
    const view: RecapView = {
      kind: 'recap',
      generatedAt: NOW.toISOString(),
      since: '2026-12-01T12:00:00.000Z',
      days: 7,
      projectId: null,
      totals: { projects: 1, completed: 1, blocked: 0, inProgress: 1, checkpoints: 3 },
      projects: [
        {
          projectId: 'worklog',
          projectName: 'worklog',
          completed: [
            {
              id: 'c1111111-0000-0000-0000-000000000001',
              projectId: 'worklog',
              projectName: 'worklog',
              title: 'Ship CLI styling',
              status: 'completed',
              active: false,
              branch: 'feat/ui',
              summary: 'Done',
              nextStep: null,
              updatedAt: '2026-12-07T12:00:00.000Z',
              archived: false,
              stale: false,
              checkpointCount: 2,
              highlights: ['Added theme.ts'],
              completedAt: '2026-12-07T12:00:00.000Z',
            },
          ],
          active: [
            {
              id: 'a2222222-0000-0000-0000-000000000002',
              projectId: 'worklog',
              projectName: 'worklog',
              title: 'Write docs',
              status: 'in_progress',
              active: true,
              branch: 'main',
              summary: 'Drafting',
              nextStep: null,
              updatedAt: '2026-12-08T11:00:00.000Z',
              archived: false,
              stale: false,
              checkpointCount: 1,
              highlights: ['Drafting'],
              completedAt: null,
            },
          ],
        },
      ],
    };

    const unicodePlain = stripVTControlCharacters(renderRecapStyled(view, TTY_THEME));
    expect(unicodePlain).toContain('1 completed • 1 active • 0 blocked');
    expect(unicodePlain).toContain('Completed ─');
    expect(unicodePlain).toContain('Active ─');
    expect(unicodePlain).not.toContain('Next:');

    const asciiPlain = stripVTControlCharacters(renderRecapStyled(view, ASCII_STYLED_THEME));
    expect(asciiPlain).toContain('Completed -');
    expect(asciiPlain).toContain('Active -');
  });

  it('tints wl handoff Markdown in TTY mode with zero added characters or lines', () => {
    const raw = [
      '## WorkLog handoff: Stripe webhook retry',
      '- Thread: a4f91c22-0000-0000-0000-000000000001',
      '- Project: payments-api',
      '- Status: blocked [active] [STALE] · updated 2026-12-08 10:00Z (2h)',
      '- Branch: feat/webhooks',
      '### Latest summary',
      'Rotated [REDACTED] webhook secret',
      '### Next step',
      'Confirm header with support',
      'Resume from the next step above; confirm it with the user before large changes.',
      '',
    ].join('\n');

    const styled = renderHandoffStyled(raw, TTY_THEME);
    expect(styled).toMatch(/\x1b\[[0-9;]*m/);
    expect(stripVTControlCharacters(styled)).toBe(raw);
  });

  it('renders wl init with aligned checkmarks, muted legacy removals, amber warning, and compact footer', () => {
    const result: InitResult = {
      dryRun: false,
      cancelled: false,
      detected: {
        git: { inRepo: true, isTrackedHooksPath: true },
        worklogOnPath: true,
        cursor: { detected: true, mcpPath: '/tmp/.cursor/mcp.json' },
        claudeCode: { detected: false, mcpPath: '/tmp/.claude.json' },
        copilot: { detected: false, mcpTargets: [] },
        copilotCli: { detected: false, displayDir: '~/.copilot', mcpPath: '', skillPath: '' },
        gemini: { detected: false, instructionsPath: '' },
        antigravity: { detected: false, mcpTargets: [], skillPath: '' },
      },
      steps: [
        { category: 'config', target: 'Config (~/.worklogrc)', status: 'wired', detail: 'created' },
        { category: 'hooks', target: 'Removed legacy WorkLog hook block from .git/hooks/post-commit', status: 'removed', detail: 'removed' },
        { category: 'hooks', target: 'Tracked core.hooksPath (.husky/)', status: 'warning', detail: 'Remove legacy blocks manually' },
        { category: 'mcp', target: 'Cursor MCP (~/.cursor/mcp.json)', status: 'already_configured', detail: 'ok' },
      ],
    };

    const styled = renderInitStyled(result, 42, TTY_THEME);
    const plain = stripVTControlCharacters(styled);
    expect(plain).toContain('WorkLog_ init');
    expect(plain).toContain('✔ Config (~/.worklogrc)');
    expect(plain).toContain('─ Removed legacy WorkLog hook block');
    expect(plain).toContain('! Tracked core.hooksPath (.husky/) — Remove legacy blocks manually');
    expect(plain).toContain('Done in 42ms • Local SQLite • Zero API keys');
    expect(plain.trimEnd().split('\n').at(-1)).toBe('Next: wl start "my task"');

    const dryRun = stripVTControlCharacters(renderInitStyled({ ...result, dryRun: true }, undefined, TTY_THEME));
    expect(dryRun).toContain('Dry-run');
    expect(dryRun).not.toContain('Next:');

    const cancelled = stripVTControlCharacters(renderInitStyled({ ...result, cancelled: true }, undefined, TTY_THEME));
    expect(cancelled).toContain('Cancelled');
    expect(cancelled).not.toContain('Next:');
  });

  it('renders grouped --help sections in both TTY and plain modes', () => {
    const plainHelp = globalHelp(COMMANDS);
    expect(plainHelp).toContain('Daily Flow:');
    expect(plainHelp).toContain('Views & Context:');
    expect(plainHelp).toContain('Setup & Meta:');
    expect(plainHelp).not.toContain('WorkLog_');
    expect(plainHelp).not.toMatch(/\x1b\[[0-9;]*m/);

    const styledHelp = globalHelp(COMMANDS, TTY_THEME, '0.1.2');
    expect(styledHelp).toMatch(/\x1b\[[0-9;]*m/);
    expect(stripVTControlCharacters(styledHelp)).toContain('WorkLog_ v0.1.2');
    expect(stripVTControlCharacters(styledHelp)).toContain('Daily Flow:');
  });

  it('runs interactive wl use picker when stdin and stdout are TTYs and switches active thread', async () => {
    const { run, storage } = createHarness();
    await run(['start', 'Task One', '-p', 'alpha']);
    await run(['start', 'Task Two', '-p', 'alpha']);

    const emitter = new EventEmitter();
    const writes: string[] = [];
    const pickerIo = {
      stdin: {
        isTTY: true,
        isRaw: false,
        setRawMode: () => {},
        resume: () => {
          // Move down to the second item and press Enter on next tick.
          setImmediate(() => {
            emitter.emit('data', Buffer.from('\x1b[B', 'utf8'));
            emitter.emit('data', Buffer.from('\r', 'utf8'));
          });
        },
        pause: () => {},
        on: (event: 'data', listener: (chunk: Buffer | string) => void) => emitter.on(event, listener),
        off: (event: 'data', listener: (chunk: Buffer | string) => void) => emitter.off(event, listener),
      },
      stdout: {
        write: (chunk: string) => {
          writes.push(chunk);
          return true;
        },
      },
    };

    const result = await run(['use', '-p', 'alpha'], {
      env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color' },
      isStdoutTTY: true,
      isStdinTTY: true,
      pickerIo,
    });
    expect(result.code).toBe(0);
    expect(stripVTControlCharacters(result.stdout)).toContain('✔ alpha · Active: Task One');
    expect((await storage.getActiveThread('alpha'))?.title).toBe('Task One');
  });

  it('renders styled one-line confirmations for start, add (with [REDACTED] highlight), and done in TTY mode', async () => {
    const { run } = createHarness();
    const ttyOpts = {
      env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color' },
      isStdoutTTY: true,
    };

    const started = await run(['start', 'Stripe webhook retry', '-p', 'payments-api'], ttyOpts);
    expect(started.code).toBe(0);
    expect(started.stdout).toMatch(/\x1b\[[0-9;]*m/);
    expect(stripVTControlCharacters(started.stdout)).toMatch(/^✔ payments-api · Started: Stripe webhook retry \(id-\d+\)$/);

    const added = await run(['Rotated token=ghp_1234567890abcdef1234567890', '-p', 'payments-api'], ttyOpts);
    expect(added.code).toBe(0);
    expect(added.stdout).toMatch(/\x1b\[33m\[REDACTED/);
    expect(stripVTControlCharacters(added.stdout)).toContain('✔ payments-api · in_progress ·');

    const completed = await run(['done', 'Shipped fix', '-p', 'payments-api'], ttyOpts);
    expect(completed.code).toBe(0);
    expect(stripVTControlCharacters(completed.stdout)).toMatch(/^✔ payments-api · Completed: Stripe webhook retry \(id-\d+\)$/);
  });

  it('dims stderr telemetry disclosure only when stderr is a TTY and keeps it plain otherwise', async () => {
    const ttyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-stderr-tty-'));
    const plainHome = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-stderr-plain-'));
    try {
      const ttyErr: string[] = [];
      const plainErr: string[] = [];
      const telemetryConfig = { ...TEST_CONFIG, telemetryEnabled: true };

      const makeServices = () => {
        const harness = createHarness(telemetryConfig);
        return {
          loadConfig: () => telemetryConfig,
          openApp: async () => {
            await harness.storage.init();
            return {
              config: telemetryConfig,
              storage: harness.storage,
              threads: (await import('../../../core/index.js')).createThreadService({ storage: harness.storage }),
              close: async () => {},
            };
          },
        };
      };

      await runCli(
        {
          argv: ['daily'],
          cwd: ttyHome,
          homeDir: ttyHome,
          env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color', WORKLOG_TELEMETRY_ENDPOINT: 'invalid://skip', NO_UPDATE_NOTIFIER: '1' },
          io: { stdout: () => {}, stderr: (line) => ttyErr.push(line) },
          isStdoutTTY: false,
          isStderrTTY: true,
        },
        { services: makeServices() },
      );

      expect(ttyErr).toHaveLength(1);
      expect(ttyErr[0]).toMatch(/\x1b\[2m/);
      expect(stripVTControlCharacters(ttyErr[0] ?? '')).toBe(TELEMETRY_NOTICE_LINE);

      await runCli(
        {
          argv: ['daily'],
          cwd: plainHome,
          homeDir: plainHome,
          env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color', WORKLOG_TELEMETRY_ENDPOINT: 'invalid://skip', NO_UPDATE_NOTIFIER: '1' },
          io: { stdout: () => {}, stderr: (line) => plainErr.push(line) },
          isStdoutTTY: true,
          isStderrTTY: false,
        },
        { services: makeServices() },
      );

      expect(plainErr).toEqual([TELEMETRY_NOTICE_LINE]);
    } finally {
      fs.rmSync(ttyHome, { recursive: true, force: true });
      fs.rmSync(plainHome, { recursive: true, force: true });
    }
  });
});
