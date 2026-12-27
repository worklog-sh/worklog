import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readUpdateCache, type McpUpdateHint, type UpdateCache } from '../../src/core/updates/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(REPO_ROOT, 'dist', 'bin.js');

type PkgJson = { readonly name: string; readonly version: string };
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as PkgJson;

const bumpPatch = (version: string, delta = 1): string => {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major ?? 0}.${minor ?? 0}.${(patch ?? 0) + delta}`;
};

const NEXT_VERSION = bumpPatch(PKG.version, 1);
const NEXT_NEXT_VERSION = bumpPatch(PKG.version, 2);

type JsonRpcFrame = {
  readonly jsonrpc?: string;
  readonly id?: number;
  readonly result?: {
    readonly isError?: boolean;
    readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
  };
  readonly error?: unknown;
};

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

const runMcpSession = async (options: {
  readonly homeDir: string;
  readonly cachePath: string;
  readonly requests: readonly Record<string, unknown>[];
  readonly expectedResponses: number;
  readonly envOverrides?: Record<string, string | undefined>;
  readonly binPath?: string;
}): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly frames: JsonRpcFrame[];
}> => {
  const child = spawn(process.execPath, [options.binPath ?? BIN, 'mcp'], {
    cwd: options.homeDir,
    env: buildCleanEnv(options.homeDir, options.cachePath, options.envOverrides),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  const frames: JsonRpcFrame[] = [];

  const waitForResponses = new Promise<void>((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for ${options.expectedResponses} MCP responses; got ${frames.length}. stderr=${stderr}`));
    }, 10_000);

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      buffer += text;
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        newlineIndex = buffer.indexOf('\n');
        if (line.trim() === '') {
          continue;
        }
        try {
          frames.push(JSON.parse(line) as JsonRpcFrame);
        } catch (error) {
          clearTimeout(timer);
          child.kill('SIGKILL');
          reject(new Error(`Non-JSON line emitted on stdout: ${line}`, { cause: error }));
          return;
        }
        if (frames.length >= options.expectedResponses) {
          clearTimeout(timer);
          resolve();
          return;
        }
      }
    });
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });

  for (const request of options.requests) {
    child.stdin.write(`${JSON.stringify(request)}\n`);
  }

  await waitForResponses;
  child.stdin.end();

  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('worklog mcp hung after stdin EOF'));
    }, 3_000);
    child.once('exit', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });

  const rawLines = stdout.endsWith('\n') ? stdout.slice(0, -1).split('\n') : stdout.split('\n');
  const parsedFrames = rawLines.filter(Boolean).map((line) => JSON.parse(line) as JsonRpcFrame);
  expect(parsedFrames).toHaveLength(options.expectedResponses);
  return { code, stdout, stderr, frames: parsedFrames };
};

const initRequests = (): Record<string, unknown>[] => [
  {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mcp-update-test', version: '1.0.0' },
    },
  },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
];

const writeCache = (cachePath: string, partial: Partial<UpdateCache>): void => {
  const full: UpdateCache = {
    lastCheckedAt: Date.now(),
    lastAttemptAt: Date.now(),
    latestVersion: null,
    lastNotifiedAt: null,
    lastNotifiedVersion: null,
    lastMcpNotifiedAt: null,
    lastMcpNotifiedVersion: null,
    ...partial,
  };
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(full, null, 2));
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

const extractHint = (frame: JsonRpcFrame | undefined): McpUpdateHint | undefined => {
  const content = frame?.result?.content ?? [];
  for (const block of content) {
    if (block.type !== 'text' || typeof block.text !== 'string') {
      continue;
    }
    try {
      const parsed = JSON.parse(block.text) as { updateAvailable?: McpUpdateHint };
      if (parsed.updateAvailable !== undefined) {
        return parsed.updateAvailable;
      }
    } catch {
      // Plain text / Markdown content block.
    }
  }
  return undefined;
};

// Each test spawns several `worklog mcp` processes; slow Windows runners need more than the 5s default.
describe('updates/mcp-integration (dist/bin.js mcp)', { timeout: 60_000 }, () => {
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
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-mcp-upd-'));
    tempDirs.push(homeDir);
    return { homeDir, cachePath: path.join(homeDir, 'update-check.json') };
  };

  it('triggers detached refresh on startup with 0 bytes on stderr and pure JSON-RPC on stdout', async () => {
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: PKG.name, version: NEXT_VERSION }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const { homeDir, cachePath } = makeIsolated();
      const session = await runMcpSession({
        homeDir,
        cachePath,
        requests: initRequests(),
        expectedResponses: 1,
        envOverrides: { WORKLOG_UPDATE_REGISTRY_URL: baseUrl },
      });

      expect(session.code).toBe(0);
      expect(session.stderr).toBe('');
      await waitForCondition(() => readUpdateCache(cachePath).latestVersion === NEXT_VERSION);
      expect(requests).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('surfaces updateAvailable once per process and once per release, respects npx argv1, and re-surfaces on a newer release', async () => {
    const { homeDir, cachePath } = makeIsolated();
    writeCache(cachePath, { latestVersion: NEXT_VERSION });

    // Create a symlink inside `/_npx/` to exercise real argv1 npx detection.
    const npxDir = path.join(homeDir, '_npx', 'worklog');
    fs.mkdirSync(npxDir, { recursive: true });
    const npxBin = path.join(npxDir, 'bin.js');
    fs.symlinkSync(BIN, npxBin);

    // Session 1: first eligible call (`start_thread`) receives hint; second eligible call (`switch_thread`) omits it.
    const session1 = await runMcpSession({
      homeDir,
      cachePath,
      binPath: npxBin,
      requests: [
        ...initRequests(),
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'start_thread',
            arguments: { project: 'demo', title: 'Task 1' },
          },
        },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'switch_thread',
            arguments: { project: 'demo' },
          },
        },
      ],
      expectedResponses: 3,
    });

    expect(session1.code).toBe(0);
    expect(session1.stderr).toBe('');

    const startPayload = JSON.parse(session1.frames.find((f) => f.id === 2)?.result?.content?.[0]?.text ?? '{}') as {
      threadId?: string;
      updateAvailable?: McpUpdateHint;
    };
    expect(startPayload.threadId).toBeTruthy();
    expect(startPayload.updateAvailable).toMatchObject({
      current: PKG.version,
      latest: NEXT_VERSION,
      command: `npx ${PKG.name}@latest mcp`,
    });
    expect(startPayload.updateAvailable?.note).toContain('Update your MCP config command');

    // Second eligible call in the same process omits updateAvailable.
    expect(extractHint(session1.frames.find((f) => f.id === 3))).toBeUndefined();

    // Cache records lastMcpNotifiedVersion.
    const cacheAfter1 = readUpdateCache(cachePath);
    expect(cacheAfter1.lastMcpNotifiedVersion).toBe(NEXT_VERSION);
    expect(cacheAfter1.lastMcpNotifiedAt).toBeTypeOf('number');

    // Session 2 (restarted process within 7d for same version): omits updateAvailable.
    const session2 = await runMcpSession({
      homeDir,
      cachePath,
      requests: [
        ...initRequests(),
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'read_logs', arguments: { format: 'json' } },
        },
      ],
      expectedResponses: 2,
    });
    expect(session2.code).toBe(0);
    expect(session2.stderr).toBe('');
    expect(extractHint(session2.frames.find((f) => f.id === 2))).toBeUndefined();

    // Session 3 (cache updated to a newer release): surfaces once immediately on markdown read_logs as a second content block.
    writeCache(cachePath, {
      latestVersion: NEXT_NEXT_VERSION,
      lastMcpNotifiedAt: cacheAfter1.lastMcpNotifiedAt,
      lastMcpNotifiedVersion: NEXT_VERSION,
    });
    const session3 = await runMcpSession({
      homeDir,
      cachePath,
      requests: [
        ...initRequests(),
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'read_logs', arguments: { format: 'markdown' } },
        },
      ],
      expectedResponses: 2,
    });
    expect(session3.code).toBe(0);
    expect(session3.stderr).toBe('');
    const readMdContent = session3.frames.find((f) => f.id === 2)?.result?.content ?? [];
    expect(readMdContent).toHaveLength(2);
    expect(readMdContent[0]?.text).not.toContain('updateAvailable');
    expect(JSON.parse(readMdContent[1]?.text ?? '{}')).toEqual({
      updateAvailable: expect.objectContaining({
        current: PKG.version,
        latest: NEXT_NEXT_VERSION,
        command: `npm install -g ${PKG.name}@latest`,
      }),
    });
    expect(readUpdateCache(cachePath).lastMcpNotifiedVersion).toBe(NEXT_NEXT_VERSION);
  });

  it('omits updateAvailable on log_checkpoint, get_handoff, and failed calls without consuming the pending hint', async () => {
    const { homeDir, cachePath } = makeIsolated();

    // Seed a thread first with update notifier disabled so our test session starts with an existing thread.
    const seed = await runMcpSession({
      homeDir,
      cachePath,
      envOverrides: { NO_UPDATE_NOTIFIER: '1' },
      requests: [
        ...initRequests(),
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'start_thread', arguments: { project: 'alpha', title: 'Existing task' } },
        },
      ],
      expectedResponses: 2,
    });
    const seededThreadId = (
      JSON.parse(seed.frames.find((f) => f.id === 2)?.result?.content?.[0]?.text ?? '{}') as { threadId: string }
    ).threadId;

    writeCache(cachePath, { latestVersion: NEXT_VERSION });

    // Call failed read_logs, failed log_checkpoint (missing threadId), valid log_checkpoint, valid get_handoff,
    // and finally valid read_logs (json) which MUST still receive the unconsumed pending hint!
    const session = await runMcpSession({
      homeDir,
      cachePath,
      requests: [
        ...initRequests(),
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'read_logs', arguments: { project: 'does-not-exist' } },
        },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'log_checkpoint', arguments: { summary: 'Missing threadId' } },
        },
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'log_checkpoint',
            arguments: { threadId: seededThreadId, summary: 'Milestone reached', nextStep: 'Finish tests' },
          },
        },
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'get_handoff', arguments: { threadId: seededThreadId } },
        },
        {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'read_logs', arguments: { format: 'json' } },
        },
      ],
      expectedResponses: 6,
    });

    expect(session.code).toBe(0);
    expect(session.stderr).toBe('');

    // Failed calls returned isError: true and no hint.
    expect(session.frames.find((f) => f.id === 2)?.result?.isError).toBe(true);
    expect(extractHint(session.frames.find((f) => f.id === 2))).toBeUndefined();
    expect(session.frames.find((f) => f.id === 3)?.result?.isError).toBe(true);
    expect(extractHint(session.frames.find((f) => f.id === 3))).toBeUndefined();

    // log_checkpoint and get_handoff never attach updateAvailable.
    expect(extractHint(session.frames.find((f) => f.id === 4))).toBeUndefined();
    const handoffFrame = session.frames.find((f) => f.id === 5);
    expect(handoffFrame?.result?.content).toHaveLength(1);
    expect(handoffFrame?.result?.content?.[0]?.text).not.toContain('updateAvailable');

    // Final eligible call receives the hint because none of the earlier calls consumed it.
    expect(extractHint(session.frames.find((f) => f.id === 6))).toMatchObject({
      current: PKG.version,
      latest: NEXT_VERSION,
    });
  });

  it('produces 0 HTTP requests, 0 bytes stderr, and no updateAvailable on all MCP opt-outs', async () => {
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: NEXT_VERSION }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const cases: Array<{
        readonly rc?: Record<string, unknown>;
        readonly env?: Record<string, string>;
      }> = [
        { rc: { mcpUpdateNotice: false } },
        { rc: { updateCheckEnabled: false } },
        { env: { NO_UPDATE_NOTIFIER: '1' } },
        { env: { DO_NOT_TRACK: '1' } },
        { env: { CI: 'true' } },
      ];

      for (const testCase of cases) {
        const { homeDir, cachePath } = makeIsolated();
        if (testCase.rc !== undefined) {
          fs.writeFileSync(path.join(homeDir, '.worklogrc'), JSON.stringify(testCase.rc));
        }
        // Leave lastCheckedAt null so an unsuppressed server would try to hit the mock registry,
        // and seed latestVersion so an unsuppressed server would also attach a hint.
        writeCache(cachePath, { lastCheckedAt: null, lastAttemptAt: null, latestVersion: NEXT_VERSION });

        const session = await runMcpSession({
          homeDir,
          cachePath,
          requests: [
            ...initRequests(),
            {
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/call',
              params: { name: 'start_thread', arguments: { project: 'optout', title: 'Silent' } },
            },
          ],
          expectedResponses: 2,
          envOverrides: { WORKLOG_UPDATE_REGISTRY_URL: baseUrl, ...testCase.env },
        });

        expect(session.code).toBe(0);
        expect(session.stderr).toBe('');
        expect(extractHint(session.frames.find((f) => f.id === 2))).toBeUndefined();
      }

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(requests).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
