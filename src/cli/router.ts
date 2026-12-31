import { parseArgs } from 'node:util';
import {
  ConfigError,
  SyncError,
  checkAndNotifyUpdate,
  closestMatch,
  loadConfig,
  maybeShowStarNudge,
  openApp,
  readPackageMeta,
  recordCliTelemetry,
  triggerCliAutoSync,
  type TelemetryExtras,
  type WorkLogConfig,
} from '../core/index.js';
import { StorageError, ValidationError } from '../storage/contracts.js';
import { COMMANDS } from './commands/index.js';
import { CliError, EXIT_OK, EXIT_RUNTIME, EXIT_USAGE, UsageError } from './errors.js';
import { globalHelp } from './help.js';
import type { CliEnv, CommandContext, CommandEntry, CommandServices, ParsedArgs } from './types.js';
import { createTheme, extractGlobalUiFlags, type Theme } from './ui/index.js';
import { cliVersion } from './version.js';

/** Planned commands; they never fall through to `wl "<note>"`. */
export const RESERVED_COMMANDS: readonly string[] = [];

const DEFAULT_COMMAND = 'add';
const BARE_DEFAULT_COMMAND = 'status';
const HELP_FLAGS = new Set(['-h', '--help']);
const VERSION_FLAGS = new Set(['-v', '--version']);

export type RunCliOptions = {
  readonly commands?: readonly CommandEntry[];
  readonly services?: Partial<CommandServices>;
};

const findCommand = (commands: readonly CommandEntry[], name: string): CommandEntry | undefined => {
  return commands.find((entry) => entry.name === name || (entry.aliases ?? []).includes(name));
};

const isParseArgsError = (error: unknown): error is Error & { code: string } => {
  return error instanceof Error && 'code' in error
    && typeof error.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS');
};

const stderrNoticeTheme = (
  commandName: string,
  ctx: CommandContext,
  structured: { readonly json?: boolean; readonly jsonl?: boolean },
): Theme => {
  return createTheme({
    command: commandName,
    stream: { isTTY: ctx.isStderrTTY === true },
    env: ctx.env,
    ...(ctx.uiFlags === undefined ? {} : { flags: ctx.uiFlags }),
    ...(ctx.columns === undefined ? {} : { columns: ctx.columns }),
    ...(structured.json === true ? { json: true } : {}),
    ...(structured.jsonl === true ? { jsonl: true } : {}),
  });
};

const loadPostCommandConfig = (ctx: CommandContext, dbPath?: string): WorkLogConfig | undefined => {
  try {
    return ctx.loadConfig(dbPath === undefined ? undefined : { dbPath });
  } catch {
    return undefined;
  }
};

const emitCliTelemetry = (
  commandName: string,
  config: WorkLogConfig,
  ctx: CommandContext,
  stderrTheme: Theme,
  extras?: TelemetryExtras,
): boolean => {
  // MCP emits its own telemetry from the server handshake instead of waiting for exit.
  if (commandName === 'mcp') {
    return false;
  }
  let wroteNotice = false;
  try {
    recordCliTelemetry(commandName, config, {
      env: ctx.env,
      homeDir: ctx.homeDir,
      cwd: ctx.cwd,
      cliVersion: cliVersion(),
      ...(extras === undefined ? {} : { extras }),
      writeStderr: (line) => {
        wroteNotice = true;
        ctx.io.stderr(stderrTheme.color ? stderrTheme.dim(line) : line);
      },
    });
  } catch {
    // Telemetry is best-effort and must never fail a CLI command.
  }
  return wroteNotice;
};

const emitCliUpdateNotice = (
  commandName: string,
  config: WorkLogConfig,
  ctx: CommandContext,
  stderrTheme: Theme,
): boolean => {
  if (commandName === 'mcp') {
    return false;
  }
  let wroteNotice = false;
  try {
    const pkg = readPackageMeta();
    checkAndNotifyUpdate({
      command: commandName,
      currentVersion: pkg.version,
      packageName: pkg.name,
      ...(config.updateCheckEnabled === undefined ? {} : { updateCheckEnabled: config.updateCheckEnabled }),
      env: ctx.env,
      homeDir: ctx.homeDir,
      isStderrTTY: ctx.isStderrTTY ?? false,
      stderr: {
        write: (chunk: Uint8Array | string): boolean => {
          wroteNotice = true;
          const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
          const line = text.replace(/\r?\n$/, '');
          ctx.io.stderr(stderrTheme.color ? stderrTheme.dim(line) : line);
          return true;
        },
      },
      ...(ctx.argv1 === undefined ? {} : { argv1: ctx.argv1 }),
    });
  } catch {
    // Update checks are best-effort and must never fail a CLI command.
  }
  return wroteNotice;
};

const emitCliStarNudge = (
  commandName: string,
  config: WorkLogConfig,
  ctx: CommandContext,
  stderrTheme: Theme,
  structured: { readonly json?: boolean; readonly jsonl?: boolean },
  priorNoticeWritten: boolean,
): void => {
  if (commandName === 'mcp') {
    return;
  }
  try {
    const shown = maybeShowStarNudge({
      command: commandName,
      ...(config.starPromptEnabled === undefined ? {} : { starPromptEnabled: config.starPromptEnabled }),
      isStderrTTY: ctx.isStderrTTY ?? false,
      structuredOutput: structured.json === true || structured.jsonl === true,
      priorNoticeWritten,
      env: ctx.env,
      homeDir: ctx.homeDir,
      writeStderr: (line) => ctx.io.stderr(stderrTheme.color ? stderrTheme.dim(line) : line),
    });
    if (shown) {
      recordCliTelemetry('star_prompt', config, {
        env: ctx.env,
        homeDir: ctx.homeDir,
        cwd: ctx.cwd,
        cliVersion: cliVersion(),
        writeStderr: () => {},
      });
    }
  } catch {
    // Star nudge is best-effort and must never fail a CLI command.
  }
};

const runCommand = async (entry: CommandEntry, args: readonly string[], ctx: CommandContext): Promise<number> => {
  const handler = await entry.load();
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      options: { ...handler.options, help: { type: 'boolean', short: 'h' } },
      allowPositionals: handler.allowPositionals,
      strict: true,
    });
  } catch (error) {
    if (isParseArgsError(error)) {
      // Node quotes the raw argument, which may be note text, so it is never echoed.
      const message = error.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL'
        ? `"${entry.name}" does not take positional arguments.`
        : error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION'
          ? `Unknown option. Run "worklog ${entry.name} --help"; for a note starting with "-", use: wl -- "<note>"`
          : error.message;
      throw new UsageError(message, { cause: error });
    }
    throw error;
  }

  if (parsed.values.help === true) {
    ctx.io.stdout(handler.help);
    return EXIT_OK;
  }
  const runResult = await handler.run(ctx, parsed);
  const parsedValues: ParsedArgs['values'] = parsed.values;
  const structured = {
    json: parsedValues.json === true,
    jsonl: parsedValues.jsonl === true,
  };
  const explicitDb = typeof parsedValues.db === 'string' && parsedValues.db.trim() !== ''
    ? parsedValues.db.trim()
    : undefined;
  const postConfig = loadPostCommandConfig(ctx, explicitDb);
  if (postConfig !== undefined) {
    const stderrTheme = stderrNoticeTheme(entry.name, ctx, structured);
    const wroteTelemetryNotice = emitCliTelemetry(entry.name, postConfig, ctx, stderrTheme, runResult?.telemetry);
    const wroteUpdateNotice = emitCliUpdateNotice(entry.name, postConfig, ctx, stderrTheme);
    emitCliStarNudge(entry.name, postConfig, ctx, stderrTheme, structured, wroteTelemetryNotice || wroteUpdateNotice);
    if (entry.name !== 'mcp' && entry.name !== 'sync') {
      try {
        triggerCliAutoSync(entry.name, postConfig, ctx);
      } catch {
        // Auto-sync is best-effort and must never fail a CLI command.
      }
    }
  }
  return EXIT_OK;
};

const typoSuggestion = (argv: readonly string[], names: readonly string[]): string | undefined => {
  const [word] = argv;
  if (argv.length !== 1 || word === undefined || word.startsWith('-') || /\s/.test(word)) {
    return undefined;
  }
  return closestMatch(word, names, (name) => (name.length <= 4 ? 1 : 2));
};

const dispatch = async (ctx: CommandContext, commands: readonly CommandEntry[]): Promise<number> => {
  const { argv, io } = ctx;
  const [first, ...rest] = argv;

  if (first === undefined) {
    const statusEntry = findCommand(commands, BARE_DEFAULT_COMMAND);
    if (statusEntry !== undefined) {
      return runCommand(statusEntry, [], ctx);
    }
  }

  if (first === undefined || HELP_FLAGS.has(first) || (first === 'help' && rest.length === 0)) {
    const helpTheme = createTheme({
      command: 'help',
      stream: { isTTY: ctx.isStdoutTTY === true },
      env: ctx.env,
      ...(ctx.uiFlags === undefined ? {} : { flags: ctx.uiFlags }),
      ...(ctx.columns === undefined ? {} : { columns: ctx.columns }),
    });
    io.stdout(globalHelp(commands, helpTheme, cliVersion()));
    return EXIT_OK;
  }
  if (first === 'help') {
    const entry = findCommand(commands, rest[0] ?? '');
    if (entry === undefined) {
      throw new UsageError('Unknown command. Run "worklog --help" to see available commands.');
    }
    io.stdout((await entry.load()).help);
    return EXIT_OK;
  }
  if (VERSION_FLAGS.has(first)) {
    io.stdout(cliVersion());
    return EXIT_OK;
  }

  const entry = findCommand(commands, first);
  if (entry !== undefined) {
    return runCommand(entry, rest, ctx);
  }
  if (RESERVED_COMMANDS.includes(first)) {
    throw new UsageError(`"${first}" is not available yet.`);
  }

  const fallback = findCommand(commands, DEFAULT_COMMAND);
  if (fallback === undefined) {
    throw new UsageError('Unknown command. Run "worklog --help" to see available commands.');
  }
  if (first === '--') {
    return runCommand(fallback, argv, ctx);
  }

  const names = [...commands.flatMap((command) => [command.name, ...(command.aliases ?? [])]), ...RESERVED_COMMANDS];
  const suggestion = typoSuggestion(argv, names);
  if (suggestion !== undefined) {
    throw new UsageError(`Unknown command. Did you mean "${suggestion}"? To log a one-word note, run: worklog add <note>`);
  }
  return runCommand(fallback, argv, ctx);
};

const reportError = (error: unknown, env: CliEnv): number => {
  const write = (message: string): void => env.io.stderr(`worklog: ${message}`);
  if (error instanceof UsageError) {
    write(error.message);
    return EXIT_USAGE;
  }
  if (error instanceof ValidationError) {
    write(error.message);
    return EXIT_USAGE;
  }
  if (error instanceof CliError || error instanceof ConfigError || error instanceof StorageError || error instanceof SyncError) {
    write(error.message);
    return EXIT_RUNTIME;
  }
  if (env.env.WORKLOG_DEBUG === '1' && error instanceof Error) {
    write(error.stack ?? error.message);
  } else {
    write('unexpected error (set WORKLOG_DEBUG=1 for details).');
  }
  return EXIT_RUNTIME;
};

/** Runs one CLI invocation and returns the exit code; never throws. */
export const runCli = async (env: CliEnv, options: RunCliOptions = {}): Promise<number> => {
  const extracted = extractGlobalUiFlags(env.argv);
  const mergedFlags = { ...env.uiFlags, ...extracted.flags };
  const services: CommandServices = {
    loadConfig: options.services?.loadConfig
      ?? ((overrides) => loadConfig({ env: env.env, homeDir: env.homeDir, cwd: env.cwd, overrides })),
    openApp: options.services?.openApp ?? openApp,
  };
  try {
    return await dispatch(
      { ...env, argv: extracted.argv, uiFlags: mergedFlags, ...services },
      options.commands ?? COMMANDS,
    );
  } catch (error) {
    return reportError(error, env);
  }
};
