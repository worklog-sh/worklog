import { parseArgs, type ParseArgsConfig } from 'node:util';
import type { ViewStorage } from '../../core/index.js';
import { NotFoundError, ValidationError } from '../../storage/contracts.js';
import { EXIT_OK, EXIT_RUNTIME, EXIT_USAGE, UsageError } from '../errors.js';
import type { CommandContext, ParsedArgs } from '../types.js';
import { canPromptInteractively, createTheme, type Theme } from '../ui/index.js';

export { EXIT_OK, EXIT_USAGE, UsageError };
export const EXIT_NOT_FOUND = EXIT_RUNTIME;

export type OutStream = { write(chunk: string): unknown };

/** Everything a command touches outside storage, injectable for tests. */
export type CommandIO = {
  stdout: OutStream;
  stderr: OutStream;
  now?: () => Date;
  cwd?: string;
};

type Options = NonNullable<ParseArgsConfig['options']>;

const isParseArgsError = (error: unknown): error is Error & { code: string } => {
  return error instanceof Error && 'code' in error
    && typeof error.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS');
};

/** Strict node:util parseArgs; unknown flags and positionals become UsageError without echoing input. */
export const parseFlags = <T extends Options>(argv: readonly string[], options: T) => {
  try {
    return parseArgs({ args: [...argv], options, strict: true, allowPositionals: false }).values;
  } catch (error) {
    if (isParseArgsError(error)) {
      const message = error.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL'
        ? 'Unexpected positional argument.'
        : error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION'
          ? 'Unknown option.'
          : error.message;
      throw new UsageError(message, { cause: error });
    }
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
};

export const parseLimit = (raw: string | undefined, max: number): number | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > max) {
    throw new UsageError(`--limit must be an integer from 1 to ${max}.`);
  }
  return Number(raw);
};

export const parseDays = (raw: string | undefined, min: number, max: number): number | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw new UsageError(`--days must be an integer from ${min} to ${max}.`);
  }
  return Number(raw);
};

export const stringOption = (values: ParsedArgs['values'], name: string): string | undefined => {
  const value = values[name];
  return typeof value === 'string' ? value : undefined;
};

export const booleanOption = (values: ParsedArgs['values'], name: string): boolean | undefined => {
  const value = values[name];
  return typeof value === 'boolean' ? value : undefined;
};

export const optionalDbPath = (values: ParsedArgs['values']): string | undefined => {
  const raw = stringOption(values, 'db');
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    throw new UsageError('--db cannot be empty.');
  }
  return trimmed;
};

export const runWithStorage = async (
  ctx: CommandContext,
  values: ParsedArgs['values'],
  work: (storage: ViewStorage, now: Date) => Promise<string>,
): Promise<void> => {
  const dbPath = optionalDbPath(values);
  const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
  const app = await ctx.openApp(config);
  let rendered: string;
  try {
    rendered = await work(app.storage, new Date());
  } finally {
    await app.close();
  }
  if (rendered.length > 0) {
    ctx.io.stdout(rendered.endsWith('\n') ? rendered.slice(0, -1) : rendered);
  }
};

/** Maps known errors to an exit code and a one-line stderr message; rethrows anything else. */
export const reportError = (error: unknown, io: CommandIO): number => {
  if (error instanceof UsageError || error instanceof ValidationError) {
    io.stderr.write(`worklog: ${error.message}\n`);
    return EXIT_USAGE;
  }
  if (error instanceof NotFoundError) {
    io.stderr.write(`worklog: ${error.message}\n`);
    return EXIT_NOT_FOUND;
  }
  throw error;
};

export const nowFrom = (io: CommandIO): Date => (io.now ?? (() => new Date()))();

/** Builds the stdout Theme for a CLI command from its CommandContext. */
export const themeForCommand = (
  ctx: Pick<CommandContext, 'env' | 'isStdoutTTY' | 'columns' | 'uiFlags'>,
  command: string,
  structured: { readonly json?: boolean; readonly jsonl?: boolean } = {},
): Theme => {
  return createTheme({
    command,
    stream: { isTTY: ctx.isStdoutTTY === true },
    env: ctx.env,
    ...(ctx.uiFlags === undefined ? {} : { flags: ctx.uiFlags }),
    ...(ctx.columns === undefined ? {} : { columns: ctx.columns }),
    ...(structured.json === true ? { json: true } : {}),
    ...(structured.jsonl === true ? { jsonl: true } : {}),
  });
};

/** Evaluates whether interactive stdin prompts (pickers, confirmations) are safe in this context. */
export const canPromptInContext = (
  ctx: Pick<CommandContext, 'env' | 'isStdinTTY' | 'isStdoutTTY' | 'uiFlags'>,
  command: string,
  structured: { readonly json?: boolean; readonly jsonl?: boolean } = {},
): boolean => {
  return canPromptInteractively({
    command,
    env: ctx.env,
    stdin: { isTTY: ctx.isStdinTTY === true },
    stdout: { isTTY: ctx.isStdoutTTY === true },
    ...(ctx.uiFlags === undefined ? {} : { flags: ctx.uiFlags }),
    ...(structured.json === true ? { json: true } : {}),
    ...(structured.jsonl === true ? { jsonl: true } : {}),
  });
};
