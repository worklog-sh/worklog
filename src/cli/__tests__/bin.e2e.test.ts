import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TELEMETRY_BASE_FIELDS, TELEMETRY_NOTICE_LINE, noticeMarkerPath } from '../../core/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BIN = path.join(REPO_ROOT, 'dist', 'bin.js');
const MAX_RUN_MS = 1000;

let home: string;
const extraTempDirs: string[] = [];

const makeTempHome = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-e2e-'));
  extraTempDirs.push(dir);
  return dir;
};

const cleanCliEnv = (homeDir: string, overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    WORKLOG_DB_PATH: path.join(homeDir, 'log.db'),
    WORKLOG_NO_TELEMETRY: '1',
    NO_UPDATE_NOTIFIER: '1',
  };
  delete env.WORKLOG_CONFIG;
  delete env.DO_NOT_TRACK;
  delete env.WORKLOG_TELEMETRY;
  delete env.WORKLOG_TELEMETRY_ENDPOINT;
  delete env.CI;
  delete env.GITHUB_ACTIONS;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
};

const runBin = (homeDir: string, args: readonly string[], envOverrides: Record<string, string | undefined> = {}) => {
  const started = performance.now();
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd: homeDir,
    env: cleanCliEnv(homeDir, envOverrides),
    encoding: 'utf8',
  });
  return {
    code: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
    ms: performance.now() - started,
  };
};

const runBinAsync = async (
  homeDir: string,
  args: readonly string[],
  envOverrides: Record<string, string | undefined> = {},
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> => {
  const child = spawn(process.execPath, [BIN, ...args], {
    cwd: homeDir,
    env: cleanCliEnv(homeDir, envOverrides),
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
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
};

const cli = (...args: string[]) => runBin(home, args);

type JsonRpcFrame = {
  readonly jsonrpc?: string;
  readonly id?: number;
  readonly result?: Record<string, unknown>;
  readonly error?: unknown;
};

const runMcpSession = async (
  homeDir: string,
  requests: readonly Record<string, unknown>[],
  expectedResponses: number,
  envOverrides: Record<string, string | undefined> = {},
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string; readonly frames: JsonRpcFrame[] }> => {
  const child = spawn(process.execPath, [BIN, 'mcp'], {
    cwd: homeDir,
    env: cleanCliEnv(homeDir, envOverrides),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  const frames: JsonRpcFrame[] = [];

  const waitForResponses = new Promise<void>((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for ${expectedResponses} MCP responses; received ${frames.length}. stdout=${stdout} stderr=${stderr}`));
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
        if (frames.length >= expectedResponses) {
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

  for (const request of requests) {
    child.stdin.write(`${JSON.stringify(request)}\n`);
  }

  await waitForResponses;
  child.stdin.end();

  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('worklog mcp hung after stdin EOF'));
    }, 3000);
    child.once('exit', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });

  // Verify the entire stdout stream (including any bytes emitted during shutdown) contains only valid JSON-RPC lines.
  const rawLines = stdout.endsWith('\n') ? stdout.slice(0, -1).split('\n') : stdout.split('\n');
  const parsedFrames = rawLines.map((line) => JSON.parse(line) as JsonRpcFrame);
  expect(parsedFrames).toHaveLength(expectedResponses);

  return { code, stdout, stderr, frames: parsedFrames };
};

const startMockTelemetryServer = async (): Promise<{
  readonly url: string;
  readonly received: Array<Record<string, unknown>>;
  close(): Promise<void>;
}> => {
  const received: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      if (body.trim() !== '') {
        received.push(JSON.parse(body) as Record<string, unknown>);
      }
      res.writeHead(204);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/collect`,
    received,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
};

beforeAll(() => {
  execFileSync(process.execPath, [path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-e2e-'));
}, 120_000);

afterEach(() => {
  for (const dir of extraTempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

// Tests spawn many `dist/bin.js` processes in sequence; slow Windows runners need more than the 5s default.
describe('dist/bin.js', { timeout: 60_000 }, () => {
  it('starts with a node shebang', () => {
    expect(fs.readFileSync(BIN, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
  });

  it('prints version and help including mcp', () => {
    const version = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;
    expect(cli('--version')).toMatchObject({ code: 0, stdout: version });
    const help = cli('--help');
    expect(help).toMatchObject({ code: 0 });
    expect(help.stdout).toContain('mcp');
    expect(help.stdout).toContain('cloud');
    expect(cli('add', '--help').stdout).toContain('Usage: worklog add');
    expect(cli('mcp', '--help').stdout).toContain('Usage: worklog mcp');
    expect(cli('cloud', '--help').stdout).toContain('Usage: worklog cloud');
  });

  it('logs via wl shorthand and add within the time budget', () => {
    cli('warm up', '-p', 'e2e');
    const timings = [cli('First note', '-p', 'e2e'), cli('add', 'Second note', '-p', 'e2e'), cli('Third', '-p', 'e2e')];
    for (const run of timings) {
      expect(run).toMatchObject({ code: 0, stderr: '' });
      expect(run.stdout).toMatch(/^\[e2e\] \(in_progress\) Logged checkpoint: /);
    }
    const median = timings.map((run) => run.ms).sort((a, b) => a - b)[1] ?? Infinity;
    expect(median).toBeLessThan(MAX_RUN_MS);

    expect(cli('read', '--active', '--jsonl').stdout.split('\n')).toHaveLength(1);
    expect(cli().stdout).toContain('## e2e');
    expect(cli('status', '-p', 'e2e').stdout).toContain('## e2e');
    expect(cli('daily', '-p', 'e2e').stdout).toContain('# Daily standup');
    expect(cli('handoff', '-p', 'e2e').stdout).toContain('## WorkLog handoff:');
  });

  it('exits 2 on invalid usage and 1 on a malformed config file', () => {
    expect(cli('add', '--bogus').code).toBe(2);
    fs.writeFileSync(path.join(home, '.worklogrc'), '{ nope');
    const result = cli('note');
    fs.rmSync(path.join(home, '.worklogrc'));
    expect(result).toMatchObject({ code: 1 });
    expect(result.stderr).toMatch(/^worklog: ~\/\.worklogrc is not valid JSON/);
  });

  it('runs worklog mcp over stdio with pure JSON-RPC on stdout and clean stdin EOF shutdown', async () => {
    const mcpHome = makeTempHome();
    const session = await runMcpSession(
      mcpHome,
      [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'bin-e2e', version: '1.0.0' },
          },
        },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'start_thread',
            arguments: {
              project: 'mcp-e2e',
              title: 'MCP E2E smoke thread',
              note: 'Logged through dist/bin.js mcp',
              nextStep: 'Verify stdout purity',
            },
          },
        },
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'log_checkpoint',
            arguments: {
              project: 'mcp-e2e',
              summary: 'Missing threadId must return isError',
            },
          },
        },
      ],
      4,
    );

    expect(session.code).toBe(0);
    expect(session.stderr).toBe('');
    expect(session.stdout.endsWith('\n')).toBe(true);
    expect(session.frames).toHaveLength(4);

    const initFrame = session.frames.find((frame) => frame.id === 1);
    const listFrame = session.frames.find((frame) => frame.id === 2);
    const startFrame = session.frames.find((frame) => frame.id === 3);
    const missingIdFrame = session.frames.find((frame) => frame.id === 4);
    expect(initFrame?.jsonrpc).toBe('2.0');
    expect(initFrame?.id).toBe(1);
    expect((initFrame?.result?.serverInfo as { name?: string } | undefined)?.name).toBe('worklog');

    const tools = (listFrame?.result?.tools as Array<{ name: string }> | undefined) ?? [];
    expect(tools.map((tool) => tool.name)).toEqual([
      'log_checkpoint',
      'start_thread',
      'switch_thread',
      'read_logs',
      'get_handoff',
    ]);

    const content = (startFrame?.result?.content as Array<{ text?: string }> | undefined) ?? [];
    const started = JSON.parse(content[0]?.text ?? '{}') as { threadId?: string; projectId?: string; status?: string };
    expect(started.threadId).toBeTruthy();
    expect(started.projectId).toBe('mcp-e2e');
    expect(started.status).toBe('in_progress');
    expect(missingIdFrame?.result?.isError).toBe(true);
  });

  it('emits 1-shot stderr telemetry notice, silent mcp handshake event, and suppresses on opt-out or CI', async () => {
    const server = await startMockTelemetryServer();
    const telemetryEnv = { WORKLOG_NO_TELEMETRY: undefined, WORKLOG_TELEMETRY_ENDPOINT: server.url };
    try {
      // 1. Fresh HOME: daily prints notice once to stderr and sends allowlisted payload.
      const freshHome = makeTempHome();
      const firstRun = await runBinAsync(freshHome, ['daily'], telemetryEnv);
      expect(firstRun.code).toBe(0);
      expect(firstRun.stderr).toBe(TELEMETRY_NOTICE_LINE);
      expect(firstRun.stdout).not.toContain('WorkLog collects');
      expect(fs.existsSync(noticeMarkerPath(freshHome))).toBe(true);

      // 2. Second run in same HOME (shorthand wl "<note>"): no stderr notice, maps to "add".
      const secondRun = await runBinAsync(freshHome, ['secret note text', '-p', 'private-repo'], telemetryEnv);
      expect(secondRun.code).toBe(0);
      expect(secondRun.stderr).toBe('');

      // 2b. `worklog cloud --json` emits structured output and records `command: "cloud"`.
      const cloudRun = await runBinAsync(freshHome, ['cloud', '--json'], telemetryEnv);
      expect(cloudRun.code).toBe(0);
      expect(cloudRun.stderr).toBe('');
      expect(JSON.parse(cloudRun.stdout)).toMatchObject({
        tier: 'cloud',
        status: 'waitlist',
        waitlistUrl: 'https://worklog.sh/cloud',
        openedInBrowser: false,
      });

      // 2c. `init` hands its enum-only `agents` extra to the router; skipping all wiring reports an empty list.
      const initRun = await runBinAsync(freshHome, ['init', '--yes', '--skip-mcp', '--skip-skills', '--json'], telemetryEnv);
      expect(initRun.code).toBe(0);

      expect(server.received).toHaveLength(4);
      const [dailyPayload, addPayload, cloudPayload, initPayload] = server.received;
      expect(Object.keys(dailyPayload ?? {}).sort()).toEqual([...TELEMETRY_BASE_FIELDS].sort());
      expect(dailyPayload).toMatchObject({ event: 'cli_command', command: 'daily' });
      expect(Object.keys(addPayload ?? {}).sort()).toEqual([...TELEMETRY_BASE_FIELDS].sort());
      expect(addPayload).toMatchObject({ event: 'cli_command', command: 'add' });
      expect(Object.keys(cloudPayload ?? {}).sort()).toEqual([...TELEMETRY_BASE_FIELDS].sort());
      expect(cloudPayload).toMatchObject({ event: 'cli_command', command: 'cloud' });
      expect(Object.keys(initPayload ?? {}).sort()).toEqual([...TELEMETRY_BASE_FIELDS, 'agents'].sort());
      expect(initPayload).toMatchObject({ event: 'cli_command', command: 'init', agents: [] });
      expect(JSON.stringify(server.received)).not.toContain('secret note text');
      expect(JSON.stringify(server.received)).not.toContain('private-repo');

      // 3. Opt-out via DO_NOT_TRACK=1, WORKLOG_NO_TELEMETRY=1, and `worklog telemetry off`: zero requests, zero notice.
      const dntHome = makeTempHome();
      const dntRun = await runBinAsync(dntHome, ['daily'], { ...telemetryEnv, DO_NOT_TRACK: '1' });
      expect(dntRun).toMatchObject({ code: 0, stderr: '' });
      expect(fs.existsSync(noticeMarkerPath(dntHome))).toBe(false);

      const noTelHome = makeTempHome();
      const noTelRun = await runBinAsync(noTelHome, ['daily'], {
        WORKLOG_TELEMETRY_ENDPOINT: server.url,
        WORKLOG_NO_TELEMETRY: '1',
      });
      expect(noTelRun).toMatchObject({ code: 0, stderr: '' });
      expect(fs.existsSync(noticeMarkerPath(noTelHome))).toBe(false);

      const rcOffHome = makeTempHome();
      const offRun = await runBinAsync(rcOffHome, ['telemetry', 'off'], telemetryEnv);
      expect(offRun).toMatchObject({ code: 0, stderr: '' });
      const afterOff = await runBinAsync(rcOffHome, ['daily'], telemetryEnv);
      expect(afterOff).toMatchObject({ code: 0, stderr: '' });
      expect(fs.existsSync(noticeMarkerPath(rcOffHome))).toBe(false);

      for (const ciEnv of [{ CI: 'true' }, { CI: '1' }, { GITHUB_ACTIONS: 'true' }]) {
        const ciHome = makeTempHome();
        const ciRun = await runBinAsync(ciHome, ['daily'], { ...telemetryEnv, ...ciEnv });
        expect(ciRun).toMatchObject({ code: 0, stderr: '' });
        expect(fs.existsSync(noticeMarkerPath(ciHome))).toBe(false);
      }

      // 4. `worklog mcp` in a fresh HOME: zero notice, zero marker file, one silent `mcp` event after the handshake.
      const mcpHome = makeTempHome();
      const mcpInitFrame = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'Claude Code E2E', version: '1.0.0' },
        },
      };
      const mcpInitializedFrame = { jsonrpc: '2.0', method: 'notifications/initialized' };
      const mcpSession = await runMcpSession(mcpHome, [mcpInitFrame, mcpInitializedFrame], 1, telemetryEnv);
      expect(mcpSession.code).toBe(0);
      expect(mcpSession.stderr).toBe('');
      expect(fs.existsSync(noticeMarkerPath(mcpHome))).toBe(false);

      // `worklog mcp` under CI=true emits zero HTTP requests and zero stderr.
      const mcpCiHome = makeTempHome();
      const mcpCiSession = await runMcpSession(mcpCiHome, [mcpInitFrame, mcpInitializedFrame], 1, { ...telemetryEnv, CI: 'true' });
      expect(mcpCiSession.code).toBe(0);
      expect(mcpCiSession.stderr).toBe('');

      // Exactly 5 requests total: daily + add + cloud + init + mcp. The pipelined handshake still resolves the agent.
      expect(server.received).toHaveLength(5);
      const mcpPayload = server.received[4];
      expect(Object.keys(mcpPayload ?? {}).sort()).toEqual([...TELEMETRY_BASE_FIELDS, 'agent'].sort());
      expect(mcpPayload).toMatchObject({ event: 'cli_command', command: 'mcp', agent: 'claude-code' });
      expect(JSON.stringify(mcpPayload)).not.toContain('E2E');
    } finally {
      await server.close();
    }
  });
});
