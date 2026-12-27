import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHandoffView, estimateTokens, openApp, loadConfig } from '../../core/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BIN = path.join(REPO_ROOT, 'dist', 'bin.js');

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*m/;
const DECORATIVE_GLYPH_RE = /[●✔↳▸]|WorkLog_/;

const assertUnstyled = (output: string, label: string): void => {
  expect(output, `${label} leaked ANSI escape codes`).not.toMatch(ANSI_ESCAPE_RE);
  expect(output, `${label} leaked decorative UI glyphs or banner`).not.toMatch(DECORATIVE_GLYPH_RE);
};

let home: string;
let dbPath: string;

const cleanEnv = (homeDir: string, overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    WORKLOG_DB_PATH: path.join(homeDir, 'log.db'),
    WORKLOG_NO_TELEMETRY: '1',
    NO_UPDATE_NOTIFIER: '1',
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
  };
  for (const key of ['CI', 'NO_COLOR', 'FORCE_COLOR', 'WORKLOG_SOURCE', 'WORKLOG_CONFIG', 'DO_NOT_TRACK']) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
};

const runBin = (
  args: readonly string[],
  envOverrides: Record<string, string | undefined> = {},
  cwd = home,
  timeoutMs = 10_000,
) => {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: cleanEnv(home, envOverrides),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    input: '',
    timeout: timeoutMs,
  });
  return {
    code: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

beforeAll(() => {
  execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'],
    { cwd: REPO_ROOT, stdio: 'inherit' },
  );
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-ansi-e2e-'));
  dbPath = path.join(home, 'log.db');

  // Seed realistic multi-thread state (blocked, in_progress, completed) for all view commands.
  expect(runBin(['start', 'Stripe webhook retry', '-p', 'payments-api', '--note', 'Waiting on Stripe', '--next', 'Verify signature header', '--branch', 'feat/webhooks']).code).toBe(0);
  expect(runBin(['add', 'Blocked on webhook key rotation', '-p', 'payments-api', '-s', 'blocked', '--next', 'Confirm idempotency key']).code).toBe(0);
  expect(runBin(['start', 'OAuth PKCE flow', '-p', 'payments-api', '--note', 'Added verifier', '--next', 'Wire callback', '--branch', 'feat/oauth']).code).toBe(0);
  expect(runBin(['start', 'Ship v0.1 release', '-p', 'docs-site', '--note', 'Published changelog']).code).toBe(0);
  expect(runBin(['done', 'Released v0.1', '-p', 'docs-site']).code).toBe(0);
}, 120_000);

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

// Each test spawns many `dist/bin.js` processes in sequence; slow Windows runners need more than the 5s default.
describe('ANSI-leak & non-interactive E2E regression suite', { timeout: 60_000 }, () => {
  it('keeps worklog mcp stdio handshake pure JSON-RPC with 0-byte stderr even under FORCE_COLOR=1 and --color', async () => {
    const child = spawn(process.execPath, [BIN, 'mcp', '--color'], {
      cwd: home,
      env: cleanEnv(home, { FORCE_COLOR: '1' }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const responsePromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Timed out waiting for MCP initialize response. stdout=${stdout} stderr=${stderr}`));
      }, 10_000);

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        if (stdout.includes('\n')) {
          clearTimeout(timer);
          resolve(stdout);
        }
      });
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'ansi-e2e', version: '1.0.0' },
      },
    })}\n`);

    await responsePromise;
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('worklog mcp hung on stdin EOF'));
      }, 3_000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    assertUnstyled(stdout, 'worklog mcp stdout');
    const frame = JSON.parse(stdout.trim()) as { jsonrpc?: string; id?: number };
    expect(frame.jsonrpc).toBe('2.0');
    expect(frame.id).toBe(1);
  });

  it('emits zero ANSI or glyphs for every structured --json and --jsonl command even under FORCE_COLOR=1 and --color', () => {
    const cases: Array<readonly string[]> = [
      ['status', '--json'],
      ['status', '--json', '--color'],
      ['daily', '--json'],
      ['daily', '--json', '--color'],
      ['read', '--json'],
      ['read', '--json', '--color'],
      ['read', '--jsonl'],
      ['read', '--jsonl', '--color'],
      ['handoff', '-p', 'payments-api', '--json'],
      ['handoff', '-p', 'payments-api', '--json', '--color'],
      ['recap', '--week', '--json'],
      ['recap', '--week', '--json', '--color'],
      ['recap', '--week', '--jsonl'],
      ['recap', '--week', '--jsonl', '--color'],
    ];

    for (const args of cases) {
      const res = runBin(args, { FORCE_COLOR: '1' });
      expect(res.code, `command ${args.join(' ')} failed: ${res.stderr}`).toBe(0);
      expect(res.stderr).toBe('');
      assertUnstyled(res.stdout, args.join(' '));
      if (args.includes('--jsonl')) {
        for (const line of res.stdout.trim().split('\n').filter(Boolean)) {
          expect(() => JSON.parse(line)).not.toThrow();
        }
      } else {
        expect(() => JSON.parse(res.stdout)).not.toThrow();
      }
    }
  });

  it('emits zero ANSI or decorative glyphs in piped non-TTY subprocesses across CLI commands', () => {
    const initHome = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-ansi-init-'));
    try {
      const pipedCases: Array<{ readonly args: readonly string[]; readonly cwd?: string }> = [
        { args: [] },
        { args: ['status'] },
        { args: ['daily'] },
        { args: ['read'] },
        { args: ['handoff', '-p', 'payments-api'] },
        { args: ['recap', '--week'] },
        { args: ['use', '-p', 'payments-api'] },
        { args: ['--help'] },
        { args: ['init', '--yes', '--skip-mcp', '--skip-skills'], cwd: initHome },
      ];

      for (const { args, cwd } of pipedCases) {
        const result = spawnSync(process.execPath, [BIN, ...args], {
          cwd: cwd ?? home,
          env: cleanEnv(cwd ?? home),
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          input: '',
          timeout: 10_000,
        });
        expect(result.status, `${args.join(' ')} stderr=${result.stderr}`).toBe(0);
        assertUnstyled(result.stdout, `piped ${args.join(' ')} stdout`);
        assertUnstyled(result.stderr, `piped ${args.join(' ')} stderr`);
      }

      // Preserve plain markers in piped status and daily output.
      const status = runBin(['status']);
      expect(status.stdout).toContain('[BLOCKED]');
      expect(status.stdout).toContain('[IN PROGRESS]');
      const daily = runBin(['daily']);
      expect(daily.stdout).toContain('[COMPLETED]');
      expect(daily.stdout).toContain('[BLOCKED]');
      expect(daily.stdout).toContain('[IN PROGRESS]');
    } finally {
      fs.rmSync(initHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('suppresses ANSI and decorative glyphs for NO_COLOR=1, CI=true, TERM=dumb, --no-color, --plain, and WORKLOG_SOURCE=git-hook', () => {
    const envCases: Array<{ readonly label: string; readonly args: readonly string[]; readonly env: Record<string, string | undefined> }> = [
      { label: 'NO_COLOR=1 (beating FORCE_COLOR=1)', args: ['daily'], env: { NO_COLOR: '1', FORCE_COLOR: '1' } },
      { label: 'CI=true', args: ['daily'], env: { CI: 'true' } },
      { label: 'TERM=dumb', args: ['daily'], env: { TERM: 'dumb' } },
      { label: '--no-color with FORCE_COLOR=1', args: ['daily', '--no-color'], env: { FORCE_COLOR: '1' } },
      { label: '--plain with FORCE_COLOR=1', args: ['daily', '--plain'], env: { FORCE_COLOR: '1' } },
      { label: 'WORKLOG_SOURCE=git-hook with FORCE_COLOR=1', args: ['daily'], env: { WORKLOG_SOURCE: 'git-hook', FORCE_COLOR: '1' } },
      { label: 'WORKLOG_SOURCE=git-hook with --color', args: ['daily', '--color'], env: { WORKLOG_SOURCE: 'git-hook' } },
    ];

    for (const testCase of envCases) {
      const res = runBin(testCase.args, testCase.env);
      expect(res.code, `${testCase.label} failed: ${res.stderr}`).toBe(0);
      assertUnstyled(res.stdout, `${testCase.label} stdout`);
      assertUnstyled(res.stderr, `${testCase.label} stderr`);
    }
  });

  it('completes bare wl use immediately without hanging when stdin is non-TTY', () => {
    const started = performance.now();
    const res = runBin(['use', '-p', 'payments-api'], {}, home, 5_000);
    const elapsedMs = performance.now() - started;

    expect(res.signal).toBeNull();
    expect(res.code).toBe(0);
    expect(elapsedMs).toBeLessThan(5_000);
    assertUnstyled(res.stdout, 'bare wl use non-TTY');
    expect(res.stdout).toContain('Stripe webhook retry');
    expect(res.stdout).toContain('OAuth PKCE flow');
  });

  it('keeps piped wl handoff raw ANSI-free Markdown under 500 tokens and matching src/core/views/', async () => {
    const piped = runBin(['handoff', '-p', 'payments-api']);
    expect(piped.code).toBe(0);
    expect(piped.stderr).toBe('');
    assertUnstyled(piped.stdout, 'piped handoff');
    expect(estimateTokens(piped.stdout)).toBeLessThanOrEqual(500);

    const config = loadConfig({ env: cleanEnv(home), homeDir: home, cwd: home, overrides: { dbPath } });
    const app = await openApp(config);
    try {
      const view = await buildHandoffView(app.storage, { project: 'payments-api' }, {}, new Date());
      // Compare everything except the volatile "(<1h)" age timestamp only if a minute boundary flips.
      const normalizeAge = (md: string): string => md.replace(/updated \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z \([^)]+\)/, 'updated <TS>');
      expect(normalizeAge(piped.stdout)).toBe(normalizeAge(view.markdown));
      expect(view.budget.estimatedTokens).toBeLessThanOrEqual(500);
    } finally {
      await app.close();
    }
  });
});
