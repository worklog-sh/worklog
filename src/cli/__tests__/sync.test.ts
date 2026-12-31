import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXIT_RUNTIME, EXIT_USAGE } from '../errors.js';
import { SyncError } from '../../core/index.js';
import { runCli } from '../router.js';

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-sync-cli-'));
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const rcPath = (): string => path.join(tempDir, '.worklogrc');
const readRc = (): Record<string, unknown> => JSON.parse(fs.readFileSync(rcPath(), 'utf8')) as Record<string, unknown>;

const invoke = async (argv: readonly string[], env: Record<string, string | undefined> = {}) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli({
    argv,
    env: { DO_NOT_TRACK: '1', NO_UPDATE_NOTIFIER: '1', WORKLOG_NO_STAR_PROMPT: '1', ...env },
    homeDir: tempDir,
    cwd: tempDir,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
};

describe('wl sync', () => {
  it('prints usage error when syncUrl/syncToken are missing or flags conflict', async () => {
    const missing = await invoke(['sync']);
    expect(missing.code).toBe(EXIT_USAGE);
    expect(missing.stderr).toContain('WORKLOG_SYNC_URL');

    const conflict = await invoke(['sync', '--push-only', '--pull-only'], {
      WORKLOG_SYNC_URL: 'http://127.0.0.1:8787',
      WORKLOG_SYNC_TOKEN: 'wl_sync_test_token_1234',
    });
    expect(conflict.code).toBe(EXIT_USAGE);
    expect(conflict.stderr).toContain('--push-only and --pull-only');

    expect((await invoke(['sync', '--rotate'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', '--url', 'https://a.example.test'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', '--token', 'wl_sync_test_12345'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'unknown'])).code).toBe(EXIT_USAGE);
  });

  it('prints --help output cleanly', async () => {
    const help = await invoke(['sync', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage: worklog sync');
    expect(help.stdout).toContain('wl sync token');
    expect(help.stdout).toContain('wl sync setup');
    expect(help.stdout).toContain('wl sync code');
  });

  it('returns exit 1 when SyncError is thrown and forwards --db/--json/--push-only cleanly', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('unauthorized', { status: 401 });
    try {
      const dbPath = path.join(tempDir, 'sync-test.db');
      const result = await invoke(['sync', '--pull-only', '--json', '--db', dbPath], {
        WORKLOG_SYNC_URL: 'http://127.0.0.1:8787',
        WORKLOG_SYNC_TOKEN: 'wl_sync_secret_cli_token',
      });
      expect(result.code).toBe(EXIT_RUNTIME);
      expect(result.stderr).toContain('authentication failed');
      expect(result.stderr).not.toContain('wl_sync_secret_cli_token');
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(new SyncError('x', 'SYNC_AUTH').code).toBe('SYNC_AUTH');
  });

  it('supports wl sync token (generate when missing, print existing, env precedence, --rotate, --json)', async () => {
    fs.writeFileSync(rcPath(), JSON.stringify({ defaultProject: 'keep-me' }));

    // Generates and saves a new token when missing, preserving existing rc keys.
    const created = await invoke(['sync', 'token']);
    expect(created.code).toBe(0);
    expect(created.stdout).toMatch(/^wl_sync_[A-Za-z0-9_-]{43}$/);
    expect(created.stderr).toContain('WORKLOG_SYNC_TOKEN');
    expect(readRc()).toEqual({ defaultProject: 'keep-me', syncToken: created.stdout });

    // Prints the existing token cleanly without rewriting or stderr noise.
    const printed = await invoke(['sync', 'token']);
    expect(printed.code).toBe(0);
    expect(printed.stdout).toBe(created.stdout);
    expect(printed.stderr).toBe('');

    // Environment variable overrides rc when printing (warns on stderr, keeps stdout clean).
    const envPrintText = await invoke(['sync', 'token'], {
      WORKLOG_SYNC_TOKEN: 'wl_sync_from_env_123456',
    });
    expect(envPrintText.code).toBe(0);
    expect(envPrintText.stdout).toBe('wl_sync_from_env_123456');
    expect(envPrintText.stderr).toContain('WORKLOG_SYNC_TOKEN');

    const envPrint = await invoke(['sync', 'token', '--json'], {
      WORKLOG_SYNC_TOKEN: 'wl_sync_from_env_123456',
    });
    expect(envPrint.code).toBe(0);
    expect(envPrint.stderr).toContain('WORKLOG_SYNC_TOKEN');
    expect(JSON.parse(envPrint.stdout)).toEqual({
      token: 'wl_sync_from_env_123456',
      source: 'env',
      created: false,
      rotated: false,
    });

    // --rotate in text mode warns with worklog: prefix and notes env override.
    const rotatedText = await invoke(['sync', 'token', '--rotate'], {
      WORKLOG_SYNC_TOKEN: 'wl_sync_from_env_123456',
    });
    expect(rotatedText.code).toBe(0);
    expect(rotatedText.stdout).toMatch(/^wl_sync_[A-Za-z0-9_-]{43}$/);
    expect(rotatedText.stderr).toContain('worklog: generated a new syncToken');
    expect(rotatedText.stderr).toContain('WORKLOG_SYNC_TOKEN');

    // --rotate replaces rc token and flags envOverride when env var is set.
    const rotated = await invoke(['sync', 'token', '--rotate', '--json'], {
      WORKLOG_SYNC_TOKEN: 'wl_sync_from_env_123456',
    });
    expect(rotated.code).toBe(0);
    const rotatedJson = JSON.parse(rotated.stdout) as {
      token: string;
      source: string;
      created: boolean;
      rotated: boolean;
      envOverride?: boolean;
    };
    expect(rotatedJson.token).toMatch(/^wl_sync_[A-Za-z0-9_-]{43}$/);
    expect(rotatedJson.token).not.toBe(created.stdout);
    expect(rotatedJson).toMatchObject({ source: 'config', created: false, rotated: true, envOverride: true });
    expect(readRc().syncToken).toBe(rotatedJson.token);

    expect((await invoke(['sync', 'token', '--push-only'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'token', '--pull-only'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'token', '--db', path.join(tempDir, 'x.db')])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'token', '--url', 'https://a.example.test'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'token', '--token', 'wl_sync_x'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'token', 'extra'])).code).toBe(EXIT_USAGE);
  });

  it('supports wl sync setup (positional/--url, auto-generate token, preserve existing, reject invalid input)', async () => {
    const missing = await invoke(['sync', 'setup']);
    expect(missing.code).toBe(EXIT_USAGE);

    const bothUrls = await invoke(['sync', 'setup', 'https://a.example.test', '--url', 'https://b.example.test']);
    expect(bothUrls.code).toBe(EXIT_USAGE);

    const badUrl = await invoke(['sync', 'setup', 'https://sync.example.test?secret=TOPSECRET']);
    expect(badUrl.code).toBe(EXIT_USAGE);
    expect(badUrl.stderr).not.toContain('TOPSECRET');

    const badTok = await invoke(['sync', 'setup', 'https://sync.example.test', '--token', 'bad token']);
    expect(badTok.code).toBe(EXIT_USAGE);
    expect(badTok.stderr).not.toContain('bad token');

    // First setup auto-generates token and normalizes URL.
    const first = await invoke(['sync', 'setup', 'https://sync.example.test///', '--json']);
    expect(first.code).toBe(0);
    const firstJson = JSON.parse(first.stdout) as { syncUrl: string; tokenSource: string; tokenCreated: boolean; token: string };
    expect(firstJson.syncUrl).toBe('https://sync.example.test');
    expect(firstJson.tokenSource).toBe('config');
    expect(firstJson.tokenCreated).toBe(true);
    expect(firstJson.token).toMatch(/^wl_sync_[A-Za-z0-9_-]{43}$/);

    // Subsequent URL-only setup preserves existing token without echoing it.
    const second = await invoke(['sync', 'setup', '--url', 'https://new.example.test']);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('https://new.example.test');
    expect(second.stdout).not.toContain(firstJson.token);
    expect(readRc()).toEqual({ syncUrl: 'https://new.example.test', syncToken: firstJson.token });

    // Token-only update reuses existing syncUrl without overwriting rc with env URL.
    const third = await invoke(['sync', 'setup', '--token', 'wl_sync_custom_token_1234', '--json'], {
      WORKLOG_SYNC_URL: 'https://env.example.test',
      WORKLOG_SYNC_TOKEN: 'wl_sync_env_override_1234',
    });
    expect(third.code).toBe(0);
    expect(third.stderr).toContain('WORKLOG_SYNC_URL');
    expect(third.stderr).toContain('WORKLOG_SYNC_TOKEN');
    expect(readRc()).toEqual({ syncUrl: 'https://new.example.test', syncToken: 'wl_sync_custom_token_1234' });

    // Token-only setup in text mode does not echo token or claim env-only syncUrl was saved.
    fs.rmSync(rcPath(), { force: true });
    const envOnlySetup = await invoke(['sync', 'setup', '--token', 'wl_sync_secret_no_echo_99'], {
      WORKLOG_SYNC_URL: 'https://env.example.test',
    });
    expect(envOnlySetup.code).toBe(0);
    expect(envOnlySetup.stdout).toContain('Saved syncToken in ~/.worklogrc.');
    expect(envOnlySetup.stdout).not.toContain('Saved syncUrl');
    expect(envOnlySetup.stdout).not.toContain('wl_sync_secret_no_echo_99');
    expect(envOnlySetup.stderr).toContain('WORKLOG_SYNC_URL');
    expect(readRc()).toEqual({ syncToken: 'wl_sync_secret_no_echo_99' });

    expect((await invoke(['sync', 'setup', 'https://a.example.test', '--rotate'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'setup', 'https://a.example.test', '--push-only'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'setup', 'https://a.example.test', '--pull-only'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'setup', 'https://a.example.test', '--db', path.join(tempDir, 'x.db')])).code).toBe(EXIT_USAGE);
  });

  it('supports wl sync code against /v1/sync/pair-code and handles unconfigured, 401, and 404 cleanly', async () => {
    const unconfigured = await invoke(['sync', 'code']);
    expect(unconfigured.code).toBe(EXIT_USAGE);
    expect(unconfigured.stderr).toContain('wl sync setup');

    expect((await invoke(['sync', 'code', '--rotate'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'code', '--url', 'https://a.example.test'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'code', '--token', 'wl_sync_x'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'code', '--push-only'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'code', '--pull-only'])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'code', '--db', path.join(tempDir, 'x.db')])).code).toBe(EXIT_USAGE);
    expect((await invoke(['sync', 'code', 'extra'])).code).toBe(EXIT_USAGE);

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, init) => {
        expect(String(url)).toBe('https://sync.example.test/v1/sync/pair-code');
        expect(init?.method).toBe('POST');
        return new Response(JSON.stringify({
          code: 'K7M2-9X4P',
          expiresAt: '2026-12-30T10:03:00.000Z',
          expiresIn: 180,
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      };

      const textRes = await invoke(['sync', 'code'], {
        WORKLOG_SYNC_URL: 'https://sync.example.test',
        WORKLOG_SYNC_TOKEN: 'wl_sync_secret_pair_token',
      });
      expect(textRes.code).toBe(0);
      expect(textRes.stdout).toContain('Pairing code: K7M2-9X4P');
      expect(textRes.stdout).toContain('Expires in:   3m (single use)');
      expect(textRes.stdout).toContain('MCP URL:      https://sync.example.test/mcp');
      expect(textRes.stdout).not.toContain('wl_sync_secret_pair_token');

      const jsonRes = await invoke(['sync', 'code', '--json'], {
        WORKLOG_SYNC_URL: 'https://sync.example.test',
        WORKLOG_SYNC_TOKEN: 'wl_sync_secret_pair_token',
      });
      expect(jsonRes.code).toBe(0);
      expect(JSON.parse(jsonRes.stdout)).toEqual({
        code: 'K7M2-9X4P',
        expiresAt: '2026-12-30T10:03:00.000Z',
        expiresIn: 180,
        mcpUrl: 'https://sync.example.test/mcp',
      });

      globalThis.fetch = async () => new Response('not found', { status: 404 });
      const oldRes = await invoke(['sync', 'code'], {
        WORKLOG_SYNC_URL: 'https://sync.example.test',
        WORKLOG_SYNC_TOKEN: 'wl_sync_secret_pair_token',
      });
      expect(oldRes.code).toBe(EXIT_RUNTIME);
      expect(oldRes.stderr).toContain('does not support pairing codes yet');
      expect(oldRes.stderr).not.toContain('wl_sync_secret_pair_token');

      globalThis.fetch = async () => new Response('unauthorized', { status: 401 });
      const authRes = await invoke(['sync', 'code'], {
        WORKLOG_SYNC_URL: 'https://sync.example.test',
        WORKLOG_SYNC_TOKEN: 'wl_sync_secret_pair_token',
      });
      expect(authRes.code).toBe(EXIT_RUNTIME);
      expect(authRes.stderr).toContain('authentication failed');
      expect(authRes.stderr).not.toContain('wl_sync_secret_pair_token');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
