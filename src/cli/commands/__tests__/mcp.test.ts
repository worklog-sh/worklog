import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppContext, WorkLogConfig } from '../../../core/index.js';
import { createThreadService, noticeMarkerPath } from '../../../core/index.js';
import { InMemoryStorageAdapter } from '../../../storage/memory-adapter.js';
import type { StartMcpServerOptions } from '../../../mcp/index.js';
import type { CommandContext } from '../../types.js';
import { UsageError } from '../io.js';
import { runMcpCommand } from '../mcp.js';

const BASE_CONFIG: WorkLogConfig = {
  dbPath: ':memory:',
  archiveAfterDays: 14,
  telemetryEnabled: false,
  redact: true,
};

const tempDirs: string[] = [];
const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-mcp-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const makeContext = (
  config: WorkLogConfig = BASE_CONFIG,
  env: Record<string, string | undefined> = { WORKLOG_DEBUG: '0' },
) => {
  const homeDir = makeTempDir();
  const storage = new InMemoryStorageAdapter();
  const threads = createThreadService({ storage });
  const close = vi.fn(async () => {});
  const loadConfig = vi.fn((overrides?: { dbPath?: string }) => ({
    ...config,
    ...(overrides?.dbPath === undefined ? {} : { dbPath: overrides.dbPath }),
  }));
  const openApp = vi.fn(async (resolved: WorkLogConfig): Promise<AppContext> => ({
    config: resolved,
    storage,
    threads,
    close,
  }));
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx: CommandContext = {
    argv: ['mcp'],
    cwd: homeDir,
    env,
    homeDir,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    loadConfig,
    openApp,
  };
  return { ctx, storage, threads, close, loadConfig, openApp, stdout, stderr };
};

describe('worklog mcp command', () => {
  it('forwards resolved config, storage, threads, and env to startMcpServer with zero stdout/stderr', async () => {
    const { ctx, storage, threads, close, loadConfig, openApp, stdout, stderr } = makeContext();
    const startServer = vi.fn(async () => {});

    await runMcpCommand(ctx, { values: { db: '/tmp/custom.db' }, positionals: [] }, startServer);

    expect(loadConfig).toHaveBeenCalledWith({ dbPath: '/tmp/custom.db' });
    expect(openApp).toHaveBeenCalledTimes(1);
    expect(startServer).toHaveBeenCalledWith({
      config: { ...BASE_CONFIG, dbPath: '/tmp/custom.db' },
      storage,
      threads,
      cwd: ctx.cwd,
      env: ctx.env,
      homeDir: ctx.homeDir,
      reportTelemetry: expect.any(Function),
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
  });

  it('closes app storage even when startMcpServer throws and rejects empty --db', async () => {
    const { ctx, close } = makeContext();
    const boom = new Error('transport failure');
    const startServer = vi.fn(async () => {
      throw boom;
    });

    await expect(runMcpCommand(ctx, { values: {}, positionals: [] }, startServer)).rejects.toThrow('transport failure');
    expect(close).toHaveBeenCalledTimes(1);

    await expect(runMcpCommand(ctx, { values: { db: '   ' }, positionals: [] }, vi.fn())).rejects.toBeInstanceOf(UsageError);
  });

  it('sends nothing at startup and emits silent mcp/mcp_tool events only through the server reporter', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const { ctx, stdout, stderr } = makeContext(
        { ...BASE_CONFIG, telemetryEnabled: true },
        { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' },
      );
      const startServer = vi.fn(async (options: StartMcpServerOptions) => {
        expect(fetchSpy).not.toHaveBeenCalled();
        options.reportTelemetry?.('mcp', { agent: 'cursor' });
        options.reportTelemetry?.('mcp_tool', { tool: 'get_handoff', agent: 'cursor' });
      });

      await runMcpCommand(ctx, { values: {}, positionals: [] }, startServer);

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const bodies = fetchSpy.mock.calls.map((call) => JSON.parse(String(call[1]?.body)));
      expect(bodies[0]).toMatchObject({ command: 'mcp', agent: 'cursor' });
      expect(bodies[1]).toMatchObject({ command: 'mcp_tool', tool: 'get_handoff', agent: 'cursor' });
      expect(stdout).toEqual([]);
      expect(stderr).toEqual([]);
      expect(fs.existsSync(noticeMarkerPath(ctx.homeDir))).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('re-reads config per event so `telemetry off` silences an already-running server', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const { ctx, loadConfig } = makeContext(
        { ...BASE_CONFIG, telemetryEnabled: true },
        { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' },
      );
      await runMcpCommand(ctx, { values: {}, positionals: [] }, vi.fn(async (options: StartMcpServerOptions) => {
        options.reportTelemetry?.('mcp', { agent: 'cursor' });
        loadConfig.mockReturnValue({ ...BASE_CONFIG, telemetryEnabled: false });
        options.reportTelemetry?.('mcp_tool', { tool: 'read_logs', agent: 'cursor' });
      }));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('does not emit mcp telemetry when openApp fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const { ctx, openApp } = makeContext(
        { ...BASE_CONFIG, telemetryEnabled: true },
        { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' },
      );
      openApp.mockRejectedValueOnce(new Error('db open failure'));

      await expect(runMcpCommand(ctx, { values: {}, positionals: [] }, vi.fn())).rejects.toThrow('db open failure');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('emits zero mcp telemetry when opted out and never breaks startup if recorder throws', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const optedOutCases: Array<[WorkLogConfig, Record<string, string | undefined>]> = [
        [{ ...BASE_CONFIG, telemetryEnabled: false }, { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' }],
        [{ ...BASE_CONFIG, telemetryEnabled: true }, { DO_NOT_TRACK: '1', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' }],
        [{ ...BASE_CONFIG, telemetryEnabled: true }, { WORKLOG_NO_TELEMETRY: '1', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' }],
        [{ ...BASE_CONFIG, telemetryEnabled: true }, { WORKLOG_TELEMETRY: '0', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' }],
        [{ ...BASE_CONFIG, telemetryEnabled: true }, { CI: 'true', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' }],
        [{ ...BASE_CONFIG, telemetryEnabled: true }, { GITHUB_ACTIONS: 'true', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' }],
      ];

      for (const [config, env] of optedOutCases) {
        const { ctx, stdout, stderr } = makeContext(config, env);
        await runMcpCommand(ctx, { values: {}, positionals: [] }, vi.fn(async (options: StartMcpServerOptions) => {
          options.reportTelemetry?.('mcp', { agent: 'cursor' });
          options.reportTelemetry?.('mcp_tool', { tool: 'read_logs', agent: 'cursor' });
        }));
        expect(stdout).toEqual([]);
        expect(stderr).toEqual([]);
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      const { ctx } = makeContext({ ...BASE_CONFIG, telemetryEnabled: true });
      const startServer = vi.fn(async (options: StartMcpServerOptions) => {
        expect(() => options.reportTelemetry?.('mcp', { agent: 'other' })).not.toThrow();
      });
      const throwingRecorder = vi.fn(() => {
        throw new Error('telemetry failure');
      });
      await runMcpCommand(ctx, { values: {}, positionals: [] }, startServer, throwingRecorder);
      expect(startServer).toHaveBeenCalledTimes(1);
      expect(throwingRecorder).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
