import type { ThreadStatus } from '../../storage/contracts.js';
import {
  ALL_STATUSES,
  buildReadView,
  OPEN_STATUSES,
  READ_DEFAULT_LIMIT,
  READ_MAX_LIMIT,
  renderJson,
  renderJsonl,
  renderReadMarkdown,
  type ViewStorage,
} from '../../core/index.js';
import type { CommandHandler, ParsedArgs } from '../types.js';
import { renderReadStyled, type Theme } from '../ui/index.js';
import {
  booleanOption,
  type CommandIO,
  EXIT_OK,
  nowFrom,
  parseFlags,
  parseLimit,
  reportError,
  runWithStorage,
  stringOption,
  themeForCommand,
  UsageError,
} from './io.js';

export type ReadOptions = {
  active?: boolean;
  project?: string;
  status?: ThreadStatus;
  limit?: number;
  json?: boolean;
  jsonl?: boolean;
  includeArchived?: boolean;
};

export const READ_HELP = [
  'Usage: worklog read [options]',
  '',
  'List threads filtered by status or project.',
  '',
  'Options:',
  '      --active            Only open threads (in_progress and blocked)',
  '  -s, --status <status>   in_progress | blocked | completed',
  '  -p, --project <name>    Filter to one project',
  `      --limit <n>         Max threads to show, 1..${READ_MAX_LIMIT} (default: ${READ_DEFAULT_LIMIT})`,
  '      --json              Output as a JSON object',
  '      --jsonl             Output one JSON thread per line',
  '      --include-archived  Include archived completed threads',
  '      --db <path>         Database path for this run',
  '  -h, --help              Show this help',
].join('\n');

const READ_FLAG_OPTIONS = {
  active: { type: 'boolean' },
  project: { type: 'string', short: 'p' },
  status: { type: 'string', short: 's' },
  limit: { type: 'string' },
  json: { type: 'boolean' },
  jsonl: { type: 'boolean' },
  'include-archived': { type: 'boolean' },
} as const;

const isStatus = (value: string): value is ThreadStatus => (ALL_STATUSES as readonly string[]).includes(value);

const readOptionsFromValues = (values: ParsedArgs['values']): ReadOptions => {
  const status = stringOption(values, 'status');
  if (status !== undefined && !isStatus(status)) {
    throw new UsageError(`--status must be one of: ${ALL_STATUSES.join(', ')}.`);
  }
  const limit = parseLimit(stringOption(values, 'limit'), READ_MAX_LIMIT);
  const active = booleanOption(values, 'active');
  const project = stringOption(values, 'project');
  const json = booleanOption(values, 'json');
  const jsonl = booleanOption(values, 'jsonl');
  const includeArchived = booleanOption(values, 'include-archived');
  return {
    ...(active === undefined ? {} : { active }),
    ...(project === undefined ? {} : { project }),
    ...(status === undefined ? {} : { status }),
    ...(limit === undefined ? {} : { limit }),
    ...(json === undefined ? {} : { json }),
    ...(jsonl === undefined ? {} : { jsonl }),
    ...(includeArchived === undefined ? {} : { includeArchived }),
  };
};

const validateReadOptions = (options: ReadOptions): void => {
  if (options.active === true && options.status !== undefined) {
    throw new UsageError('Use either --active or --status, not both.');
  }
  if (options.json === true && options.jsonl === true) {
    throw new UsageError('Use either --json or --jsonl, not both.');
  }
};

const executeRead = async (
  storage: ViewStorage,
  options: ReadOptions,
  now: Date,
  theme?: Theme,
): Promise<string> => {
  validateReadOptions(options);
  const statuses = options.active === true
    ? OPEN_STATUSES
    : options.status === undefined ? undefined : [options.status];
  const view = await buildReadView(storage, {
    ...(statuses === undefined ? {} : { statuses }),
    ...(options.project === undefined ? {} : { project: options.project }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    includeArchived: options.includeArchived === true,
  }, now);
  if (options.json === true) {
    return renderJson(view);
  }
  if (options.jsonl === true) {
    return renderJsonl(view);
  }
  return theme?.color === true ? renderReadStyled(view, theme) : renderReadMarkdown(view);
};

export const parseReadArgs = (argv: readonly string[]): ReadOptions => {
  return readOptionsFromValues(parseFlags(argv, READ_FLAG_OPTIONS));
};

/** `worklog read`: filtered threads as Markdown, JSON, or JSONL. Returns the exit code. */
export const runRead = async (storage: ViewStorage, options: ReadOptions, io: CommandIO): Promise<number> => {
  try {
    io.stdout.write(await executeRead(storage, options, nowFrom(io)));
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

export const handler: CommandHandler = {
  help: READ_HELP,
  options: { ...READ_FLAG_OPTIONS, db: { type: 'string' } },
  allowPositionals: false,
  async run(ctx, { values }) {
    const options = readOptionsFromValues(values);
    validateReadOptions(options);
    const theme = themeForCommand(ctx, 'read', {
      ...(options.json === true ? { json: true } : {}),
      ...(options.jsonl === true ? { jsonl: true } : {}),
    });
    await runWithStorage(ctx, values, (storage, now) => executeRead(storage, options, now, theme));
  },
};
