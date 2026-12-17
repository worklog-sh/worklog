import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..', '..');
const FIXTURE_SERVER = path.join(TEST_DIR, 'fixtures', 'stdio-server.ts');
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const textOf = (result: unknown): string => {
  const content = typeof result === 'object' && result !== null && 'content' in result
    ? result.content
    : undefined;
  const items = Array.isArray(content) ? content : [];
  const first = items[0] as { type?: string; text?: string } | undefined;
  return first?.type === 'text' && typeof first.text === 'string' ? first.text : '';
};

const envRecord = (overrides: Record<string, string>): Record<string, string> => {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      base[key] = value;
    }
  }
  return { ...base, NO_UPDATE_NOTIFIER: '1', ...overrides };
};

describe('MCP server stdio E2E', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  const makeTempDb = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-mcp-e2e-'));
    tempDirs.push(dir);
    return path.join(dir, 'log.db');
  };

  it('discovers all 5 tools, enforces explicit threadId over stdio, and exits cleanly with zero stdout pollution', async () => {
    const dbPath = makeTempDb();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [TSX_CLI, FIXTURE_SERVER],
      cwd: REPO_ROOT,
      env: envRecord({ WORKLOG_DB_PATH: dbPath }),
      stderr: 'pipe',
    });

    const stderrChunks: string[] = [];
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk.toString('utf8'));
    });

    const client = new Client({ name: 'e2e-client', version: '1.0.0' });
    await client.connect(transport);

    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([
        'log_checkpoint',
        'start_thread',
        'switch_thread',
        'read_logs',
        'get_handoff',
      ]);

      const started = await client.callTool({
        name: 'start_thread',
        arguments: {
          title: 'Stdio MCP transport verification',
          project: 'worklog',
        },
      });
      expect(started.isError).toBeFalsy();
      const { threadId } = JSON.parse(textOf(started)) as { threadId: string };

      const missingId = await client.callTool({
        name: 'log_checkpoint',
        arguments: {
          summary: 'Missing threadId must fail',
          project: 'worklog',
        },
      });
      expect(missingId.isError).toBe(true);
      expect(textOf(missingId)).toContain('threadId is required for log_checkpoint');

      const logged = await client.callTool({
        name: 'log_checkpoint',
        arguments: {
          threadId,
          summary: 'Verified stdio MCP transport',
          project: 'worklog',
          nextStep: 'Wire worklog mcp into CLI router',
        },
      });
      expect(logged.isError).toBeFalsy();
      expect((JSON.parse(textOf(logged)) as { threadId: string }).threadId).toBe(threadId);

      const read = await client.callTool({
        name: 'read_logs',
        arguments: { project: 'worklog', format: 'markdown' },
      });
      expect(read.isError).toBeFalsy();
      expect(textOf(read)).toContain('Verified stdio MCP transport');
      expect(textOf(read)).toContain(threadId);

      const handoff = await client.callTool({
        name: 'get_handoff',
        arguments: { threadId },
      });
      expect(handoff.isError).toBeFalsy();
      expect(textOf(handoff)).toContain('Wire worklog mcp into CLI router');
    } finally {
      await client.close();
    }

    expect(stderrChunks.join('')).toBe('');
  });

  it('emits only valid JSON-RPC on stdout and exits 0 on stdin EOF', async () => {
    const dbPath = makeTempDb();
    const child = spawn(process.execPath, [TSX_CLI, FIXTURE_SERVER], {
      cwd: REPO_ROOT,
      env: envRecord({ WORKLOG_DB_PATH: dbPath }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    const initRequest = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'raw-stdio-test', version: '1.0.0' },
      },
    });
    child.stdin.write(`${initRequest}\n`);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for initialize response')), 5000);
      child.stdout.on('data', () => {
        if (stdout.includes('\n')) {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('MCP server hung after stdin EOF'));
      }, 2000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    const lines = stdout.trim().split('\n').filter(Boolean);
    expect(lines.length).toBe(1);
    const frame = JSON.parse(lines[0] ?? '') as { jsonrpc: string; id: number; result?: { serverInfo?: { name: string } } };
    expect(frame.jsonrpc).toBe('2.0');
    expect(frame.id).toBe(1);
    expect(frame.result?.serverInfo?.name).toBe('worklog');
  });

  // Windows has no POSIX SIGTERM delivery (child.kill calls TerminateProcess); stdin EOF covers Windows shutdown.
  it.skipIf(process.platform === 'win32')('exits cleanly with code 0 on SIGTERM within 2s', async () => {
    const dbPath = makeTempDb();
    const child = spawn(process.execPath, [TSX_CLI, FIXTURE_SERVER], {
      cwd: REPO_ROOT,
      env: envRecord({ WORKLOG_DB_PATH: dbPath }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const initRequest = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'sigterm-test', version: '1.0.0' },
      },
    });
    child.stdin.write(`${initRequest}\n`);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for initialize response')), 5000);
      child.stdout.once('data', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    child.kill('SIGTERM');
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('MCP server hung after SIGTERM'));
      }, 2000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    expect(exitCode).toBe(0);
  });
});
