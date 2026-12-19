import { buildStatusView, renderJson, renderStatusMarkdown, type ViewStorage } from '../../core/index.js';
import type { CommandHandler, ParsedArgs } from '../types.js';
import { renderStatusStyled, type Theme } from '../ui/index.js';
import {
  booleanOption,
  type CommandIO,
  EXIT_OK,
  nowFrom,
  parseFlags,
  reportError,
  runWithStorage,
  stringOption,
  themeForCommand,
} from './io.js';

export type StatusOptions = { project?: string; json?: boolean };

export const STATUS_HELP = [
  'Usage: worklog status [options]',
  '       wl',
  '',
  'Live view of blocked, in-progress, and stale threads grouped by project.',
  '',
  'Options:',
  '  -p, --project <name>  Filter to one project',
  '      --json            Output as a JSON object',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

const STATUS_FLAG_OPTIONS = {
  project: { type: 'string', short: 'p' },
  json: { type: 'boolean' },
} as const;

const statusOptionsFromValues = (values: ParsedArgs['values']): StatusOptions => {
  const project = stringOption(values, 'project');
  const json = booleanOption(values, 'json');
  return {
    ...(project === undefined ? {} : { project }),
    ...(json === undefined ? {} : { json }),
  };
};

const executeStatus = async (
  storage: ViewStorage,
  options: StatusOptions,
  now: Date,
  theme?: Theme,
): Promise<string> => {
  const view = await buildStatusView(storage, options.project === undefined ? {} : { project: options.project }, now);
  if (options.json === true) {
    return renderJson(view);
  }
  return theme?.color === true ? renderStatusStyled(view, now, theme) : renderStatusMarkdown(view, now);
};

export const parseStatusArgs = (argv: readonly string[]): StatusOptions => {
  return statusOptionsFromValues(parseFlags(argv, STATUS_FLAG_OPTIONS));
};

/** `worklog status`: live snapshot of open threads. Returns the exit code. */
export const runStatus = async (storage: ViewStorage, options: StatusOptions, io: CommandIO): Promise<number> => {
  try {
    io.stdout.write(await executeStatus(storage, options, nowFrom(io)));
    return EXIT_OK;
  } catch (error) {
    return reportError(error, io);
  }
};

/** Parses argv and runs `worklog status`; usage errors exit 2. */
export const statusCommand = async (storage: ViewStorage, argv: readonly string[], io: CommandIO): Promise<number> => {
  try {
    return await runStatus(storage, parseStatusArgs(argv), io);
  } catch (error) {
    return reportError(error, io);
  }
};

export const handler: CommandHandler = {
  help: STATUS_HELP,
  options: { ...STATUS_FLAG_OPTIONS, db: { type: 'string' } },
  allowPositionals: false,
  async run(ctx, { values }) {
    const options = statusOptionsFromValues(values);
    const theme = themeForCommand(ctx, 'status', { ...(options.json === true ? { json: true } : {}) });
    await runWithStorage(ctx, values, (storage, now) => executeStatus(storage, options, now, theme));
  },
};
