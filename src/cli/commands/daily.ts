import {
  buildDailyView,
  DAILY_MAX_DAYS,
  DAILY_MIN_DAYS,
  renderDailyMarkdown,
  renderJson,
  type ViewStorage,
} from '../../core/index.js';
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
  UsageError,
} from './io.js';

export type DailyOptions = { days?: number; project?: string; json?: boolean };

export const DAILY_HELP = [
  'Usage: worklog daily [options]',
  '',
  'Standup briefing: recently completed, active in-progress, and all blocked threads.',
  'Defaults to activity since your last active day (up to 7 days back), plus all open blockers.',
  '',
  'Options:',
  `      --days <n>        Rolling window in days, ${DAILY_MIN_DAYS}..${DAILY_MAX_DAYS} (default: since last active day)`,
  '  -p, --project <name>  Filter to one project',
  '      --json            Output as a JSON object',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

const DAILY_FLAG_OPTIONS = {
  days: { type: 'string' },
  project: { type: 'string', short: 'p' },
  json: { type: 'boolean' },
} as const;

const parseDays = (raw: string | undefined): number | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^\d+$/.test(raw) || Number(raw) < DAILY_MIN_DAYS || Number(raw) > DAILY_MAX_DAYS) {
    throw new UsageError(`--days must be an integer from ${DAILY_MIN_DAYS} to ${DAILY_MAX_DAYS}.`);
  }
  return Number(raw);
};

const dailyOptionsFromValues = (values: ParsedArgs['values']): DailyOptions => {
  const days = parseDays(stringOption(values, 'days'));
  const project = stringOption(values, 'project');
  const json = booleanOption(values, 'json');
  return {
    ...(days === undefined ? {} : { days }),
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
  const view = await buildDailyView(
    storage,
    {
      ...(options.days === undefined ? {} : { days: options.days }),
      ...(options.project === undefined ? {} : { project: options.project }),
    },
    now,
  );
  if (options.json === true) {
    return renderJson(view);
  }
  return theme?.color === true ? renderDailyStyled(view, now, theme) : renderDailyMarkdown(view, now);
};

export const parseDailyArgs = (argv: readonly string[]): DailyOptions => {
  return dailyOptionsFromValues(parseFlags(argv, DAILY_FLAG_OPTIONS));
};

/** `worklog daily`: standup briefing of recently done, in-progress, and blocked threads. */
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
