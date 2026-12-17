import { recordCliTelemetry } from '../../core/index.js';
import { startMcpServer, type StartMcpServerOptions } from '../../mcp/index.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
import { cliVersion } from '../version.js';
import { optionalDbPath } from './io.js';

export const MCP_HELP = [
  'Usage: worklog mcp [options]',
  '       wl mcp [options]',
  '',
  'Run the WorkLog MCP server over stdio (JSON-RPC 2.0).',
  '',
  'Options:',
  '      --db <path>  Database path for this run',
  '  -h, --help       Show this help',
].join('\n');

export type McpServerStarter = (options: StartMcpServerOptions) => Promise<void>;
export type McpTelemetryRecorder = typeof recordCliTelemetry;

const emitMcpStartupTelemetry = (
  ctx: CommandContext,
  config: ReturnType<CommandContext['loadConfig']>,
  recordTelemetry: McpTelemetryRecorder,
): void => {
  try {
    recordTelemetry('mcp', config, {
      env: ctx.env,
      homeDir: ctx.homeDir,
      cwd: ctx.cwd,
      cliVersion: cliVersion(),
      writeStderr: ctx.io.stderr,
    });
  } catch {
    // Telemetry is best-effort and must never fail or delay MCP server startup.
  }
};

/** Runs the WorkLog MCP stdio server using resolved CLI config and storage. */
export const runMcpCommand = async (
  ctx: CommandContext,
  args: ParsedArgs,
  startServer: McpServerStarter = startMcpServer,
  recordTelemetry: McpTelemetryRecorder = recordCliTelemetry,
): Promise<void> => {
  const dbPath = optionalDbPath(args.values);
  const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
  const app = await ctx.openApp(config);
  try {
    emitMcpStartupTelemetry(ctx, config, recordTelemetry);
    await startServer({
      config,
      storage: app.storage,
      threads: app.threads,
      cwd: ctx.cwd,
      env: ctx.env,
      homeDir: ctx.homeDir,
      ...(ctx.argv1 === undefined ? {} : { argv1: ctx.argv1 }),
    });
  } finally {
    await app.close();
  }
};

export const handler: CommandHandler = {
  help: MCP_HELP,
  options: {
    db: { type: 'string' },
  },
  allowPositionals: false,
  async run(ctx, args) {
    await runMcpCommand(ctx, args);
  },
};
