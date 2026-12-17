import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readUpdateCache } from '../../src/core/updates/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(REPO_ROOT, 'dist', 'bin.js');

type PkgJson = { readonly name: string; readonly version: string };
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as PkgJson;

const bumpPatch = (version: string, delta = 1): string => {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major ?? 0}.${minor ?? 0}.${(patch ?? 0) + delta}`;
};

const NEXT_VERSION = bumpPatch(PKG.version, 1);

const buildCleanEnv = (
  homeDir: string,
  cachePath: string,
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    WORKLOG_DB_PATH: path.join(homeDir, 'log.db'),
    WORKLOG_NO_TELEMETRY: '1',
    WORKLOG_UPDATE_CACHE_PATH: cachePath,
  };
  for (const key of [
    'CI',
    'DO_NOT_TRACK',
    'NO_UPDATE_NOTIFIER',
    'WORKLOG_NO_UPDATE_NOTIFIER',
    'WORKLOG_SOURCE',
    'WORKLOG_CONFIG',
    'WORKLOG_UPDATE_CHECK_FORCE',
    'WORKLOG_UPDATE_REGISTRY_URL',
    'npm_command',
    'npm_config_user_agent',
    'PNPM_HOME',
  ]) {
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

const runBinAsync = async (
  homeDir: string,
  cachePath: string,
  args: readonly string[],
  envOverrides: Record<string, string | undefined> = {},
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> => {
  const child = spawn(process.execPath, [BIN, ...args], {
    cwd: homeDir,
    env: buildCleanEnv(homeDir, cachePath, envOverrides),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (exitCode) => resolve(exitCode));
  });
  return { code, stdout, stderr };
};

const waitForCondition = async (check: () => boolean, timeoutMs = 5_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
};

describe('updates/cli-integration (dist/bin.js)', () => {
  const tempDirs: string[] = [];

  beforeAll(() => {
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'],
      { cwd: REPO_ROOT, stdio: 'inherit' },
    );
  }, 120_000);

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // Ignore transient Windows handle locks from recently exited child processes.
      }
    }
  });

  const makeIsolated = () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-cli-upd-'));
    tempDirs.push(homeDir);
    return { homeDir, cachePath: path.join(homeDir, 'update-check.json') };
  };

  it('refreshes asynchronously without blocking, notifies once on stderr, suppresses repeats within 24h, and keeps piped runs silent', async () => {
    let releaseRegistry: (() => void) | undefined;
    const registryGate = new Promise<void>((resolve) => {
      releaseRegistry = resolve;
    });
    let requestCount = 0;

    const server = http.createServer((_req, res) => {
      requestCount += 1;
      void registryGate.then(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name: PKG.name, version: NEXT_VERSION }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const { homeDir, cachePath } = makeIsolated();

      // 1. Trigger run exits cleanly while registry response is still gated (proves non-blocking detached worker).
      const first = await runBinAsync(homeDir, cachePath, ['daily'], {
        WORKLOG_UPDATE_CHECK_FORCE: '1',
        WORKLOG_UPDATE_REGISTRY_URL: baseUrl,
      });
      expect(first.code).toBe(0);
      expect(first.stderr).toBe('');

      // Release gated mock registry and wait for detached worker to populate the cache.
      releaseRegistry?.();
      await waitForCondition(() => readUpdateCache(cachePath).latestVersion === NEXT_VERSION);
      expect(requestCount).toBe(1);

      // 2. Next interactive run prints 1-line notice to stderr only and leaves stdout clean.
      const second = await runBinAsync(homeDir, cachePath, ['daily'], {
        WORKLOG_UPDATE_CHECK_FORCE: '1',
        WORKLOG_UPDATE_REGISTRY_URL: baseUrl,
      });
      expect(second.code).toBe(0);
      expect(second.stderr).toBe(
        `Update available: ${PKG.version} → ${NEXT_VERSION}. Run \`npm install -g ${PKG.name}@latest\` to update.\n`,
      );
      expect(second.stdout).not.toContain('Update available:');

      // 3. Third run within 24h prints empty stderr and does not re-hit the registry.
      const third = await runBinAsync(homeDir, cachePath, ['daily'], {
        WORKLOG_UPDATE_CHECK_FORCE: '1',
        WORKLOG_UPDATE_REGISTRY_URL: baseUrl,
      });
      expect(third.code).toBe(0);
      expect(third.stderr).toBe('');
      expect(requestCount).toBe(1);

      // 4. Piped `wl daily --json` (non-TTY, no FORCE) emits 0 bytes on stderr even with a fresh newer cache.
      const pipedHome = makeIsolated();
      fs.writeFileSync(
        pipedHome.cachePath,
        JSON.stringify({
          lastCheckedAt: Date.now(),
          lastAttemptAt: Date.now(),
          latestVersion: NEXT_VERSION,
          lastNotifiedAt: null,
          lastNotifiedVersion: null,
          lastMcpNotifiedAt: null,
          lastMcpNotifiedVersion: null,
        }),
      );
      const piped = await runBinAsync(pipedHome.homeDir, pipedHome.cachePath, ['daily', '--json'], {
        WORKLOG_UPDATE_REGISTRY_URL: baseUrl,
      });
      expect(piped.code).toBe(0);
      expect(piped.stderr).toBe('');
      expect(() => JSON.parse(piped.stdout)).not.toThrow();
    } finally {
      releaseRegistry?.();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('produces zero requests and zero stderr when opted out via env, git-hook source, or ~/.worklogrc', async () => {
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: NEXT_VERSION }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const envCases: Array<Record<string, string>> = [
        { NO_UPDATE_NOTIFIER: '1' },
        { WORKLOG_NO_UPDATE_NOTIFIER: 'true' },
        { DO_NOT_TRACK: '1' },
        { CI: 'true' },
        { WORKLOG_SOURCE: 'git-hook' },
      ];
      for (const extraEnv of envCases) {
        const { homeDir, cachePath } = makeIsolated();
        const run = await runBinAsync(homeDir, cachePath, ['daily'], {
          WORKLOG_UPDATE_CHECK_FORCE: '1',
          WORKLOG_UPDATE_REGISTRY_URL: baseUrl,
          ...extraEnv,
        });
        expect(run.code).toBe(0);
        expect(run.stderr).toBe('');
        expect(fs.existsSync(cachePath)).toBe(false);
      }

      const rcCase = makeIsolated();
      fs.writeFileSync(path.join(rcCase.homeDir, '.worklogrc'), JSON.stringify({ updateCheckEnabled: false }));
      const rcRun = await runBinAsync(rcCase.homeDir, rcCase.cachePath, ['daily'], {
        WORKLOG_UPDATE_CHECK_FORCE: '1',
        WORKLOG_UPDATE_REGISTRY_URL: baseUrl,
      });
      expect(rcRun.code).toBe(0);
      expect(rcRun.stderr).toBe('');
      expect(fs.existsSync(rcCase.cachePath)).toBe(false);

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(requests).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
