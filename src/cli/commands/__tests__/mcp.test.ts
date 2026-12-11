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

const makeContext = (config: WorkLogConfig = BASE_CONFIG) => {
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
    env: { WORKLOG_DEBUG: '0' },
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
});
