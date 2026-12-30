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
  });

  it('prints --help output cleanly', async () => {
    const help = await invoke(['sync', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage: worklog sync');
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
});
