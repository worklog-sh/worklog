import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  MAX_RESPONSE_BYTES,
  buildRegistryUrl,
  mergeUpdateCache,
  readUpdateCache,
  type WorkerPayload,
} from '../../src/core/updates/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKER_JS = path.join(REPO_ROOT, 'dist', 'core', 'updates', 'worker.js');

const startServer = async (
  handler: http.RequestListener,
): Promise<{
  readonly baseUrl: string;
  close(): Promise<void>;
}> => {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
};

const runWorkerProcess = async (
  payload: WorkerPayload | string,
): Promise<{ readonly status: number | null; readonly stdout: string; readonly stderr: string }> => {
  const arg = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const child = spawn(process.execPath, [WORKER_JS, arg], {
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
  const status = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Worker process timed out'));
    }, 10_000);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  return { status, stdout, stderr };
};

describe('updates/worker', () => {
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
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const makeCachePath = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-worker-test-'));
    tempDirs.push(dir);
    return path.join(dir, 'update-check.json');
  };

  it('rejects non-HTTPS URLs outside localhost/127.0.0.1 and invalid package names', () => {
    expect(buildRegistryUrl('https://registry.npmjs.org', '@worklog-sh/worklog')).toBe(
      'https://registry.npmjs.org/@worklog-sh/worklog/latest',
    );
    expect(buildRegistryUrl('http://127.0.0.1:4321', 'worklog')).toBe('http://127.0.0.1:4321/worklog/latest');
    expect(buildRegistryUrl('http://localhost:4321/', '@worklog-sh/worklog')).toBe(
      'http://localhost:4321/@worklog-sh/worklog/latest',
    );
    expect(buildRegistryUrl('http://registry.npmjs.org', '@worklog-sh/worklog')).toBeNull();
    expect(buildRegistryUrl('http://example.com', 'worklog')).toBeNull();
    expect(buildRegistryUrl('file:///etc/passwd', 'worklog')).toBeNull();
    expect(buildRegistryUrl('https://user:pass@registry.npmjs.org', 'worklog')).toBeNull();
    expect(buildRegistryUrl('https://registry.npmjs.org?foo=bar', 'worklog')).toBeNull();
    expect(buildRegistryUrl('https://registry.npmjs.org#frag', 'worklog')).toBeNull();
    expect(buildRegistryUrl('https://registry.npmjs.org', '../bad')).toBeNull();
  });

  it('fetches scoped package version, sends zero telemetry headers, and preserves notification timestamps', async () => {
    const seenUrls: string[] = [];
    const seenHeaders: http.IncomingHttpHeaders[] = [];
    const server = await startServer((req, res) => {
      seenUrls.push(req.url ?? '');
      seenHeaders.push(req.headers);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: '@worklog-sh/worklog', version: '0.1.1' }));
    });

    try {
      const cachePath = makeCachePath();
      mergeUpdateCache(cachePath, () => ({
        lastNotifiedAt: 111_000,
        lastNotifiedVersion: '0.1.0',
        lastMcpNotifiedAt: 222_000,
        lastMcpNotifiedVersion: '0.1.0',
      }));

      const result = await runWorkerProcess({
        packageName: '@worklog-sh/worklog',
        registryBaseUrl: server.baseUrl,
        cachePath,
        timeoutMs: 2_500,
      });

      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
      expect(seenUrls).toEqual(['/@worklog-sh/worklog/latest']);
      expect(seenHeaders[0]?.accept).toBe('application/json');
      expect(seenHeaders[0]?.authorization).toBeUndefined();
      expect(seenHeaders[0]?.cookie).toBeUndefined();

      const updated = readUpdateCache(cachePath);
      expect(updated.latestVersion).toBe('0.1.1');
      expect(updated.lastCheckedAt).toBeTypeOf('number');
      expect(updated.lastAttemptAt).toBeTypeOf('number');
      expect(updated.lastNotifiedAt).toBe(111_000);
      expect(updated.lastNotifiedVersion).toBe('0.1.0');
      expect(updated.lastMcpNotifiedAt).toBe(222_000);
      expect(updated.lastMcpNotifiedVersion).toBe('0.1.0');
    } finally {
      await server.close();
    }
  });

  it('exits 0 silently on 500, invalid JSON, ANSI-tainted version, >256 KB body, redirect, header/body timeout, and non-localhost http', async () => {
    let mode: '500' | 'bad-json' | 'ansi' | 'oversized' | 'redirect' | 'timeout' | 'body-stall' = '500';
    let delayedTimer: NodeJS.Timeout | undefined;
    const stalledResponses: http.ServerResponse[] = [];
    const server = await startServer((_req, res) => {
      if (mode === '500') {
        res.writeHead(500);
        res.end('server error');
        return;
      }
      if (mode === 'bad-json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{broken');
        return;
      }
      if (mode === 'ansi') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.1.1\u001b[31m' }));
        return;
      }
      if (mode === 'oversized') {
        // Stream without Content-Length so the streaming byte cap is exercised.
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write(`{"version":"0.1.1","pad":"${'x'.repeat(MAX_RESPONSE_BYTES + 1024)}"}`);
        res.end();
        return;
      }
      if (mode === 'redirect') {
        res.writeHead(302, { Location: 'https://registry.npmjs.org/worklog/latest' });
        res.end();
        return;
      }
      if (mode === 'body-stall') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"version":');
        stalledResponses.push(res);
        return;
      }
      delayedTimer = setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.1.1' }));
      }, 2_000);
    });

    try {
      for (const nextMode of ['500', 'bad-json', 'ansi', 'oversized', 'redirect', 'timeout', 'body-stall'] as const) {
        mode = nextMode;
        const cachePath = makeCachePath();
        const result = await runWorkerProcess({
          packageName: 'worklog',
          registryBaseUrl: server.baseUrl,
          cachePath,
          timeoutMs: nextMode === 'timeout' || nextMode === 'body-stall' ? 150 : 2_500,
        });
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe('');
        expect(readUpdateCache(cachePath).latestVersion).toBeNull();
      }

      // Non-localhost HTTP URL and malformed payload exit 0 silently.
      const cachePath = makeCachePath();
      const nonLocal = await runWorkerProcess({
        packageName: 'worklog',
        registryBaseUrl: 'http://example.com',
        cachePath,
        timeoutMs: 500,
      });
      expect(nonLocal.status).toBe(0);
      expect(nonLocal.stdout).toBe('');
      expect(nonLocal.stderr).toBe('');
      expect(readUpdateCache(cachePath).latestVersion).toBeNull();

      const badPayload = await runWorkerProcess('not-json');
      expect(badPayload.status).toBe(0);
      expect(badPayload.stdout).toBe('');
      expect(badPayload.stderr).toBe('');
    } finally {
      if (delayedTimer !== undefined) {
        clearTimeout(delayedTimer);
      }
      for (const res of stalledResponses) {
        res.destroy();
      }
      await server.close();
    }
  });
});
