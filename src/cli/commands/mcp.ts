import { startMcpServer, type StartMcpServerOptions } from '../../mcp/index.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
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

/** Runs the WorkLog MCP stdio server using resolved CLI config and storage. */
export const runMcpCommand = async (
  ctx: CommandContext,
  args: ParsedArgs,
  startServer: McpServerStarter = startMcpServer,
): Promise<void> => {
  const dbPath = optionalDbPath(args.values);
  const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
  const app = await ctx.openApp(config);
  try {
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
