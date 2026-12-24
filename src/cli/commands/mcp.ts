import { recordCliTelemetry, type ConfigOverrides } from '../../core/index.js';
import { startMcpServer, type McpTelemetryReporter, type StartMcpServerOptions } from '../../mcp/index.js';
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

/** Builds a silent reporter; config is re-read per event so `telemetry off` reaches long-lived servers. */
const createMcpTelemetryReporter = (
  ctx: CommandContext,
  configOverrides: ConfigOverrides,
  recordTelemetry: McpTelemetryRecorder,
): McpTelemetryReporter => {
  return (command, extras) => {
    try {
      recordTelemetry(command, ctx.loadConfig(configOverrides), {
        env: ctx.env,
        homeDir: ctx.homeDir,
        cwd: ctx.cwd,
        cliVersion: cliVersion(),
        writeStderr: () => {},
        extras,
      });
    } catch {
      // Telemetry is best-effort and must never fail or delay the MCP server.
    }
  };
};

/** Runs the WorkLog MCP stdio server using resolved CLI config and storage. */
export const runMcpCommand = async (
  ctx: CommandContext,
  args: ParsedArgs,
  startServer: McpServerStarter = startMcpServer,
  recordTelemetry: McpTelemetryRecorder = recordCliTelemetry,
): Promise<void> => {
  const dbPath = optionalDbPath(args.values);
  const configOverrides: ConfigOverrides = dbPath === undefined ? {} : { dbPath };
  const config = ctx.loadConfig(configOverrides);
  const app = await ctx.openApp(config);
  try {
    await startServer({
      config,
      storage: app.storage,
      threads: app.threads,
      cwd: ctx.cwd,
      env: ctx.env,
      homeDir: ctx.homeDir,
      reportTelemetry: createMcpTelemetryReporter(ctx, configOverrides, recordTelemetry),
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
