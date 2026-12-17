import {
  RECAP_DEFAULT_DAYS,
  RECAP_MAX_DAYS,
  RECAP_MIN_DAYS,
  buildRecapView,
  renderJson,
  renderRecapJsonl,
  renderRecapMarkdown,
  type ViewStorage,
} from '../../core/index.js';
import type { CommandHandler, ParsedArgs } from '../types.js';
import { renderRecapStyled, type Theme } from '../ui/index.js';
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

export type RecapOptions = {
  week?: boolean;
  days?: number;
  project?: string;
  json?: boolean;
  jsonl?: boolean;
};

export const RECAP_HELP = [
  'Usage: worklog recap [options]',
  '',
  'Summarize completed and active work over the last N days, grouped by project.',
  '',
  'Options:',
  `      --week            Summarize the last ${RECAP_DEFAULT_DAYS} days (default)`,
  `      --days <n>        Window in days, ${RECAP_MIN_DAYS}..${RECAP_MAX_DAYS} (default: ${RECAP_DEFAULT_DAYS})`,
  '  -p, --project <name>  Filter to one project',
  '      --json            Output as a JSON object',
  '      --jsonl           Output one JSON thread per line',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

const RECAP_FLAG_OPTIONS = {
  week: { type: 'boolean' },
  days: { type: 'string' },
  project: { type: 'string', short: 'p' },
  json: { type: 'boolean' },
  jsonl: { type: 'boolean' },
} as const;

const parseDays = (raw: string | undefined): number | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^\d+$/.test(raw) || Number(raw) < RECAP_MIN_DAYS || Number(raw) > RECAP_MAX_DAYS) {
    throw new UsageError(`--days must be an integer from ${RECAP_MIN_DAYS} to ${RECAP_MAX_DAYS}.`);
  }
  return Number(raw);
};

const recapOptionsFromValues = (values: ParsedArgs['values']): RecapOptions => {
  const week = booleanOption(values, 'week');
  const days = parseDays(stringOption(values, 'days'));
  const project = stringOption(values, 'project');
  const json = booleanOption(values, 'json');
  const jsonl = booleanOption(values, 'jsonl');
  return {
    ...(week === undefined ? {} : { week }),
    ...(days === undefined ? {} : { days }),
    ...(project === undefined ? {} : { project }),
    ...(json === undefined ? {} : { json }),
    ...(jsonl === undefined ? {} : { jsonl }),
  };
};

const validateRecapOptions = (options: RecapOptions): void => {
  if (options.week === true && options.days !== undefined) {
    throw new UsageError('Use either --week or --days, not both.');
  }
  if (options.json === true && options.jsonl === true) {
    throw new UsageError('Use either --json or --jsonl, not both.');
  }
};

const executeRecap = async (
  storage: ViewStorage,
  options: RecapOptions,
  now: Date,
  theme?: Theme,
): Promise<string> => {
  validateRecapOptions(options);
  const days = options.days ?? RECAP_DEFAULT_DAYS;
  const view = await buildRecapView(storage, {
    days,
    ...(options.project === undefined ? {} : { project: options.project }),
  }, now);
  if (options.json === true) {
    return renderJson(view);
  }
  if (options.jsonl === true) {
    return renderRecapJsonl(view);
  }
  return theme?.color === true ? renderRecapStyled(view, theme) : renderRecapMarkdown(view);
};

export const parseRecapArgs = (argv: readonly string[]): RecapOptions => {
  return recapOptionsFromValues(parseFlags(argv, RECAP_FLAG_OPTIONS));
};

/** `worklog recap`: windowed summary of completed and active work. Returns the exit code. */
export const runRecap = async (storage: ViewStorage, options: RecapOptions, io: CommandIO): Promise<number> => {
  try {
    io.stdout.write(await executeRecap(storage, options, nowFrom(io)));
    return EXIT_OK;
  } catch (error) {
    return reportError(error, io);
  }
};

/** Parses argv and runs `worklog recap`; usage errors exit 2. */
export const recapCommand = async (storage: ViewStorage, argv: readonly string[], io: CommandIO): Promise<number> => {
  try {
    return await runRecap(storage, parseRecapArgs(argv), io);
  } catch (error) {
    return reportError(error, io);
  }
};

export const handler: CommandHandler = {
  help: RECAP_HELP,
  options: { ...RECAP_FLAG_OPTIONS, db: { type: 'string' } },
  allowPositionals: false,
  async run(ctx, { values }) {
    const options = recapOptionsFromValues(values);
    validateRecapOptions(options);
    const theme = themeForCommand(ctx, 'recap', {
      ...(options.json === true ? { json: true } : {}),
      ...(options.jsonl === true ? { jsonl: true } : {}),
    });
    await runWithStorage(ctx, values, (storage, now) => executeRecap(storage, options, now, theme));
  },
};
