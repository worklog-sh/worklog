import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ZodError } from 'zod';
import { ConfigError } from '../core/config/index.js';
import {
  ConflictError,
  ConnectionError,
  InvalidTransitionError,
  NotFoundError,
  StorageError,
  ValidationError,
} from '../storage/errors.js';

export type DebugLogger = (message: string) => void;

/** Writes diagnostics to stderr only when WORKLOG_DEBUG=1; never touches stdout. */
export const createDebugLogger = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  writeStderr: (chunk: string) => void = (chunk) => {
    process.stderr.write(chunk);
  },
): DebugLogger => {
  const enabled = env.WORKLOG_DEBUG === '1';
  return (message) => {
    if (enabled) {
      writeStderr(`[worklog-mcp] ${message}\n`);
    }
  };
};

const formatZodError = (error: ZodError): string => {
  const details = error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join('; ');
  return details === '' ? 'invalid arguments' : details;
};

const errorText = (error: unknown): string => {
  if (error instanceof ZodError) {
    return `Invalid input: ${formatZodError(error)}.`;
  }
  if (error instanceof ValidationError) {
    return `Invalid input: ${error.message}`;
  }
  if (error instanceof NotFoundError) {
    return `Not found: ${error.message}`;
  }
  if (error instanceof InvalidTransitionError) {
    return `Invalid state transition: ${error.message}`;
  }
  if (error instanceof ConflictError) {
    return `Conflict: ${error.message}`;
  }
  if (error instanceof ConnectionError || error instanceof StorageError) {
    return 'Storage error: unable to access local WorkLog database.';
  }
  if (error instanceof ConfigError) {
    return `Configuration error: ${error.message}`;
  }
  return 'Internal error: unexpected failure (set WORKLOG_DEBUG=1 for stderr details).';
};

/** Converts any thrown error into a structured MCP tool error without crashing stdio. */
export const toToolError = (error: unknown, debug?: DebugLogger): CallToolResult => {
  if (debug !== undefined) {
    const label = error instanceof Error ? `${error.name}: ${error.message}` : 'non-Error failure';
    debug(`tool error (${label})`);
  }
  return {
    isError: true,
    content: [{ type: 'text', text: errorText(error) }],
  };
};
