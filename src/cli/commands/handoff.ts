import {
  buildHandoffView,
  HANDOFF_DEFAULT_LIMIT,
  HANDOFF_MAX_LIMIT,
  type HandoffTarget,
  inferProjectFromCwd,
  type ReadTextFile,
  renderJson,
  type ViewStorage,
} from '../../core/index.js';
import type { CommandHandler, ParsedArgs } from '../types.js';
import { renderHandoffStyled, type Theme } from '../ui/index.js';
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

export type HandoffOptions = { thread?: string; project?: string; limit?: number; json?: boolean };

/** Handoff needs cwd inference; tests inject `readFile` to avoid touching the disk. */
export type HandoffIO = CommandIO & { readFile?: ReadTextFile };

export const HANDOFF_HELP = [
  'Usage: worklog handoff [options]',
  '',
  'Copy-ready context summary (under 500 tokens) for a fresh agent session.',
  '',
  'Options:',
  '  -t, --thread <id>     Target a specific thread',
  '  -p, --project <name>  Target the newest open thread in this project',
  `      --limit <n>       Recent checkpoints to include, 1..${HANDOFF_MAX_LIMIT} (default: ${HANDOFF_DEFAULT_LIMIT})`,
  '      --json            Output as a JSON object',
  '      --db <path>       Database path for this run',
  '  -h, --help            Show this help',
].join('\n');

const HANDOFF_FLAG_OPTIONS = {
  thread: { type: 'string', short: 't' },
  project: { type: 'string', short: 'p' },
  limit: { type: 'string' },
  json: { type: 'boolean' },
} as const;

const handoffOptionsFromValues = (values: ParsedArgs['values']): HandoffOptions => {
  const limit = parseLimit(stringOption(values, 'limit'), HANDOFF_MAX_LIMIT);
  const thread = stringOption(values, 'thread');
  const project = stringOption(values, 'project');
  const json = booleanOption(values, 'json');
  return {
    ...(thread === undefined ? {} : { thread }),
    ...(project === undefined ? {} : { project }),
    ...(limit === undefined ? {} : { limit }),
    ...(json === undefined ? {} : { json }),
  };
};

const targetFor = (options: HandoffOptions, cwd?: string, readFile?: ReadTextFile): HandoffTarget => {
  if (options.thread !== undefined && options.project !== undefined) {
    throw new UsageError('Use either --thread or --project, not both.');
  }
  if (options.thread !== undefined) {
    return { threadId: options.thread };
  }
  if (options.project !== undefined) {
    return { project: options.project };
  }
  return { inferredProject: inferProjectFromCwd(cwd ?? process.cwd(), readFile) };
};

const executeHandoff = async (
  storage: ViewStorage,
  target: HandoffTarget,
  options: HandoffOptions,
  now: Date,
  theme?: Theme,
): Promise<string> => {
  const view = await buildHandoffView(
    storage,
    target,
    options.limit === undefined ? {} : { limit: options.limit },
    now,
  );
  if (options.json === true) {
    return renderJson(view);
  }
  return theme?.color === true ? renderHandoffStyled(view.markdown, theme) : view.markdown;
};

export const parseHandoffArgs = (argv: readonly string[]): HandoffOptions => {
  return handoffOptionsFromValues(parseFlags(argv, HANDOFF_FLAG_OPTIONS));
};

/** `worklog handoff`: copy-ready Markdown (or JSON) for a fresh agent session. Returns the exit code. */
export const runHandoff = async (storage: ViewStorage, options: HandoffOptions, io: HandoffIO): Promise<number> => {
  try {
    const target = targetFor(options, io.cwd, io.readFile);
    io.stdout.write(await executeHandoff(storage, target, options, nowFrom(io)));
    return EXIT_OK;
  } catch (error) {
    return reportError(error, io);
  }
};

/** Parses argv and runs `worklog handoff`; usage errors exit 2. */
export const handoffCommand = async (storage: ViewStorage, argv: readonly string[], io: HandoffIO): Promise<number> => {
  try {
    return await runHandoff(storage, parseHandoffArgs(argv), io);
  } catch (error) {
    return reportError(error, io);
  }
};

export const handler: CommandHandler = {
  help: HANDOFF_HELP,
  options: { ...HANDOFF_FLAG_OPTIONS, db: { type: 'string' } },
  allowPositionals: false,
  async run(ctx, { values }) {
    const options = handoffOptionsFromValues(values);
    const target = targetFor(options, ctx.cwd);
    const theme = themeForCommand(ctx, 'handoff', { ...(options.json === true ? { json: true } : {}) });
    await runWithStorage(ctx, values, (storage, now) => executeHandoff(storage, target, options, now, theme));
  },
};
