import os from 'node:os';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  createMcpAutoSync,
  createMcpUpdateNotifier,
  createThreadService,
  loadConfig,
  openApp,
  readPackageMeta,
} from '../core/index.js';
import type { AppContext, McpAutoSync, McpUpdateNotifier, ThreadService, WorkLogConfig } from '../core/index.js';
import type { StorageAdapter } from '../storage/contracts.js';
import { createDebugLogger } from './errors.js';
import { createMcpServer, type McpTelemetryReporter } from './server.js';

export { createDebugLogger, toToolError, type DebugLogger } from './errors.js';
export {
  handleGetHandoff,
  handleLogCheckpoint,
  handleReadLogs,
  handleStartThread,
  handleSwitchThread,
  type McpHandlerDeps,
} from './handlers.js';
export {
  GET_HANDOFF_INPUT_SHAPE,
  getHandoffInputSchema,
  LOG_CHECKPOINT_INPUT_SHAPE,
  logCheckpointInputSchema,
  MCP_HANDOFF_DEFAULT_LIMIT,
  MCP_HANDOFF_MAX_LIMIT,
  MCP_READ_DEFAULT_LIMIT,
  MCP_READ_MAX_LIMIT,
  MISSING_THREAD_ID_MESSAGE,
  READ_LOGS_INPUT_SHAPE,
  readLogsInputSchema,
  START_THREAD_INPUT_SHAPE,
  startThreadInputSchema,
  SWITCH_THREAD_INPUT_SHAPE,
  switchThreadInputSchema,
  type GetHandoffInput,
  type LogCheckpointInput,
  type LogCheckpointOutput,
  type ReadLogsInput,
  type StartThreadInput,
  type StartThreadOutput,
  type SwitchThreadInput,
  type SwitchThreadOutput,
} from './schemas.js';
export {
  createMcpServer,
  MCP_SERVER_NAME,
  mcpServerVersion,
  type McpServerDeps,
  type McpTelemetryReporter,
} from './server.js';

export type StartMcpServerOptions = {
  readonly config?: WorkLogConfig;
  readonly storage?: StorageAdapter;
  readonly threads?: ThreadService;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly now?: () => Date;
  readonly argv1?: string;
  readonly updateNotifier?: McpUpdateNotifier;
  readonly autoSync?: McpAutoSync;
  readonly reportTelemetry?: McpTelemetryReporter;
};

/** Starts the WorkLog MCP server over stdio and resolves once shut down cleanly. */
export const startMcpServer = async (options: StartMcpServerOptions = {}): Promise<void> => {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const debug = createDebugLogger(env);

  const config = options.config ?? loadConfig({ env, homeDir, cwd });
  let ownedApp: AppContext | undefined;

  const storage = options.storage ?? (ownedApp = await openApp(config)).storage;
  const threads = options.threads ?? ownedApp?.threads ?? createThreadService({ storage });

  const pkg = readPackageMeta();
  const nowFn = options.now;
  const updateNotifier = options.updateNotifier ?? createMcpUpdateNotifier({
    currentVersion: pkg.version,
    packageName: pkg.name,
    ...(config.updateCheckEnabled === undefined ? {} : { updateCheckEnabled: config.updateCheckEnabled }),
    ...(config.mcpUpdateNotice === undefined ? {} : { mcpUpdateNotice: config.mcpUpdateNotice }),
    env,
    homeDir,
    ...(nowFn === undefined ? {} : { now: () => nowFn().getTime() }),
    ...(options.argv1 === undefined ? {} : { argv1: options.argv1 }),
  });
  updateNotifier.triggerBackgroundRefresh();
  const autoSync = options.autoSync ?? createMcpAutoSync({
    config,
    storage,
    env,
    homeDir,
    cwd,
    ...(nowFn === undefined ? {} : { now: () => nowFn().getTime() }),
  });
  autoSync.triggerStartupPull();

  const server = createMcpServer({
    config,
    storage,
    threads,
    cwd,
    debug,
    updateNotifier,
    autoSync,
    ...(options.reportTelemetry === undefined ? {} : { reportTelemetry: options.reportTelemetry }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const transport = new StdioServerTransport();

  await new Promise<void>((resolve, reject) => {
    let closing = false;

    const cleanupListeners = (): void => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      process.stdin.off('end', onStdinClose);
      process.stdin.off('close', onStdinClose);
    };

    const shutdown = async (reason: string): Promise<void> => {
      if (closing) {
        return;
      }
      closing = true;
      cleanupListeners();
      debug(`shutting down (${reason})`);
      try {
        await server.close();
      } catch (error) {
        debug(`server close error: ${error instanceof Error ? error.message : 'unknown'}`);
      }
      try {
        await autoSync.close();
      } catch {
        // Best-effort auto-sync flush on shutdown.
      }
      if (ownedApp !== undefined) {
        try {
          await ownedApp.close();
        } catch (error) {
          debug(`storage close error: ${error instanceof Error ? error.message : 'unknown'}`);
        }
      }
      resolve();
    };

    const onSignal = (signal: NodeJS.Signals): void => {
      void shutdown(signal);
    };

    const onStdinClose = (): void => {
      void shutdown('stdin EOF');
    };

    transport.onclose = () => {
      void shutdown('transport closed');
    };

    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    process.stdin.on('end', onStdinClose);
    process.stdin.on('close', onStdinClose);

    server.connect(transport).then(
      () => {
        debug('connected over stdio');
      },
      async (error: unknown) => {
        cleanupListeners();
        try {
        await autoSync.close();
      } catch {
        // Best-effort auto-sync flush on shutdown.
      }
      if (ownedApp !== undefined) {
          try {
            await ownedApp.close();
          } catch {
            // Preserve the original connect error.
          }
        }
        reject(error);
      },
    );
  });
};
