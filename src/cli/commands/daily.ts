import { buildDailyView, renderDailyMarkdown, renderJson, type ViewStorage } from '../../core/index.js';
import type { CommandHandler, ParsedArgs } from '../types.js';
import { renderDailyStyled, type Theme } from '../ui/index.js';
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

export type DailyOptions = { project?: string; json?: boolean };

export const DAILY_HELP = [
  'Usage: worklog daily [options]',
  '',
  'Morning briefing of blocked, in-progress, and stale threads grouped by project.',
  '',
  'Options:',
  '  -p, --project <name>  Filter to one project',
  '      --json            Output as a JSON object',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

const DAILY_FLAG_OPTIONS = {
  project: { type: 'string', short: 'p' },
  json: { type: 'boolean' },
} as const;

const dailyOptionsFromValues = (values: ParsedArgs['values']): DailyOptions => {
  const project = stringOption(values, 'project');
  const json = booleanOption(values, 'json');
  return {
    ...(project === undefined ? {} : { project }),
    ...(json === undefined ? {} : { json }),
  };
};

const executeDaily = async (
  storage: ViewStorage,
  options: DailyOptions,
  now: Date,
  theme?: Theme,
): Promise<string> => {
  const view = await buildDailyView(storage, options.project === undefined ? {} : { project: options.project }, now);
  if (options.json === true) {
    return renderJson(view);
  }
  return theme?.color === true ? renderDailyStyled(view, now, theme) : renderDailyMarkdown(view, now);
};

export const parseDailyArgs = (argv: readonly string[]): DailyOptions => {
  return dailyOptionsFromValues(parseFlags(argv, DAILY_FLAG_OPTIONS));
};

/** `worklog daily`: morning briefing of blocked and in-progress threads. Returns the exit code. */
export const runDaily = async (storage: ViewStorage, options: DailyOptions, io: CommandIO): Promise<number> => {
  try {
    io.stdout.write(await executeDaily(storage, options, nowFrom(io)));
    return EXIT_OK;
  } catch (error) {
    return reportError(error, io);
  }
};

/** Parses argv and runs `worklog daily`; usage errors exit 2. */
export const dailyCommand = async (storage: ViewStorage, argv: readonly string[], io: CommandIO): Promise<number> => {
  try {
    return await runDaily(storage, parseDailyArgs(argv), io);
  } catch (error) {
    return reportError(error, io);
  }
};

export const handler: CommandHandler = {
  help: DAILY_HELP,
  options: { ...DAILY_FLAG_OPTIONS, db: { type: 'string' } },
  allowPositionals: false,
  async run(ctx, { values }) {
    const options = dailyOptionsFromValues(values);
    const theme = themeForCommand(ctx, 'daily', { ...(options.json === true ? { json: true } : {}) });
    await runWithStorage(ctx, values, (storage, now) => executeDaily(storage, options, now, theme));
  },
};
