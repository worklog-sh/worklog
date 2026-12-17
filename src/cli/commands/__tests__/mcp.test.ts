import { describe, expect, it, vi } from 'vitest';
import type { AppContext, WorkLogConfig } from '../../../core/index.js';
import { createThreadService } from '../../../core/index.js';
import { InMemoryStorageAdapter } from '../../../storage/memory-adapter.js';
import type { CommandContext } from '../../types.js';
import { UsageError } from '../io.js';
import { runMcpCommand } from '../mcp.js';

const BASE_CONFIG: WorkLogConfig = {
  dbPath: ':memory:',
  archiveAfterDays: 14,
  telemetryEnabled: false,
  redact: true,
};

const makeContext = (
  config: WorkLogConfig = BASE_CONFIG,
  env: Record<string, string | undefined> = { WORKLOG_DEBUG: '0' },
) => {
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
    cwd: '/tmp/worklog-mcp-test',
    env,
    homeDir: '/tmp/worklog-home',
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

  it('emits one silent mcp startup telemetry event before startServer when enabled', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const events: string[] = [];
      const { ctx, stdout, stderr } = makeContext(
        { ...BASE_CONFIG, telemetryEnabled: true },
        { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' },
      );
      const startServer = vi.fn(async () => {
        events.push(`start:${fetchSpy.mock.calls.length}`);
      });

      await runMcpCommand(ctx, { values: {}, positionals: [] }, startServer);

      expect(events).toEqual(['start:1']);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
      expect(body.command).toBe('mcp');
      expect(stdout).toEqual([]);
      expect(stderr).toEqual([]);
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
        [{ ...BASE_CONFIG, telemetryEnabled: true }, { CI: 'true', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/events' }],
      ];

      for (const [config, env] of optedOutCases) {
        const { ctx, stdout, stderr } = makeContext(config, env);
        await runMcpCommand(ctx, { values: {}, positionals: [] }, vi.fn(async () => {}));
        expect(stdout).toEqual([]);
        expect(stderr).toEqual([]);
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      const { ctx } = makeContext({ ...BASE_CONFIG, telemetryEnabled: true });
      const startServer = vi.fn(async () => {});
      const throwingRecorder = vi.fn(() => {
        throw new Error('telemetry failure');
      });
      await runMcpCommand(ctx, { values: {}, positionals: [] }, startServer, throwingRecorder);
      expect(startServer).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
