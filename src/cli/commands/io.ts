import { parseArgs, type ParseArgsConfig } from 'node:util';
import { NotFoundError, ValidationError } from '../../storage/errors.js';

export type OutStream = { write(chunk: string): unknown };

/** Everything a command touches outside storage, injectable for tests. */
export type CommandIO = {
  stdout: OutStream;
  stderr: OutStream;
  now?: () => Date;
  cwd?: string;
};

export const EXIT_OK = 0;
export const EXIT_NOT_FOUND = 1;
export const EXIT_USAGE = 2;

/** Bad flags or flag combinations; exits with code 2. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

type Options = NonNullable<ParseArgsConfig['options']>;

/** Strict node:util parseArgs; unknown flags and positionals become UsageError. */
export const parseFlags = <T extends Options>(argv: readonly string[], options: T) => {
  try {
    return parseArgs({ args: [...argv], options, strict: true, allowPositionals: false }).values;
  } catch (error) {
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
