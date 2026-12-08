import type { ThreadStatus } from '../../storage/types.js';
import {
  ALL_STATUSES,
  buildReadView,
  OPEN_STATUSES,
  READ_MAX_LIMIT,
  renderJson,
  renderJsonl,
  renderReadMarkdown,
  type ViewStorage,
} from '../../core/views/index.js';
import { type CommandIO, EXIT_OK, nowFrom, parseFlags, parseLimit, reportError, UsageError } from './io.js';

export type ReadOptions = {
  active?: boolean;
  project?: string;
  status?: ThreadStatus;
  limit?: number;
  json?: boolean;
  jsonl?: boolean;
  includeArchived?: boolean;
};

const isStatus = (value: string): value is ThreadStatus => (ALL_STATUSES as readonly string[]).includes(value);

export const parseReadArgs = (argv: readonly string[]): ReadOptions => {
  const values = parseFlags(argv, {
    active: { type: 'boolean' },
    project: { type: 'string' },
    status: { type: 'string' },
    limit: { type: 'string' },
    json: { type: 'boolean' },
    jsonl: { type: 'boolean' },
    'include-archived': { type: 'boolean' },
  });
  if (values.status !== undefined && !isStatus(values.status)) {
    throw new UsageError(`--status must be one of: ${ALL_STATUSES.join(', ')}.`);
  }
  const limit = parseLimit(values.limit, READ_MAX_LIMIT);
  return {
    ...(values.active === undefined ? {} : { active: values.active }),
    ...(values.project === undefined ? {} : { project: values.project }),
    ...(values.status === undefined ? {} : { status: values.status }),
    ...(limit === undefined ? {} : { limit }),
    ...(values.json === undefined ? {} : { json: values.json }),
    ...(values.jsonl === undefined ? {} : { jsonl: values.jsonl }),
    ...(values['include-archived'] === undefined ? {} : { includeArchived: values['include-archived'] }),
  };
};

/** `worklog read`: filtered threads as Markdown, JSON, or JSONL. Returns the exit code. */
export const runRead = async (storage: ViewStorage, options: ReadOptions, io: CommandIO): Promise<number> => {
  try {
    if (options.active === true && options.status !== undefined) {
      throw new UsageError('Use either --active or --status, not both.');
    }
    if (options.json === true && options.jsonl === true) {
      throw new UsageError('Use either --json or --jsonl, not both.');
    }
    const statuses = options.active === true
      ? OPEN_STATUSES
      : options.status === undefined ? undefined : [options.status];
    const now = nowFrom(io);
    const view = await buildReadView(storage, {
      ...(statuses === undefined ? {} : { statuses }),
      ...(options.project === undefined ? {} : { project: options.project }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      includeArchived: options.includeArchived === true,
    }, now);
    io.stdout.write(options.json === true ? renderJson(view) : options.jsonl === true ? renderJsonl(view) : renderReadMarkdown(view));
    return EXIT_OK;
  } catch (error) {
    return reportError(error, io);
  }
};

/** Parses argv and runs `worklog read`; usage errors exit 2. */
export const readCommand = async (storage: ViewStorage, argv: readonly string[], io: CommandIO): Promise<number> => {
  try {
    return await runRead(storage, parseReadArgs(argv), io);
  } catch (error) {
    return reportError(error, io);
  }
};
