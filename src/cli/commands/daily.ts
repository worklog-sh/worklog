import { buildDailyView, renderDailyMarkdown, renderJson, type ViewStorage } from '../../core/views/index.js';
import { type CommandIO, EXIT_OK, nowFrom, parseFlags, reportError } from './io.js';

export type DailyOptions = { project?: string; json?: boolean };

export const parseDailyArgs = (argv: readonly string[]): DailyOptions => {
  const values = parseFlags(argv, { project: { type: 'string' }, json: { type: 'boolean' } });
  return {
    ...(values.project === undefined ? {} : { project: values.project }),
    ...(values.json === undefined ? {} : { json: values.json }),
  };
};

/** `worklog daily`: morning briefing of blocked and in-progress threads. Returns the exit code. */
export const runDaily = async (storage: ViewStorage, options: DailyOptions, io: CommandIO): Promise<number> => {
  try {
    const now = nowFrom(io);
    const view = await buildDailyView(storage, options.project === undefined ? {} : { project: options.project }, now);
    io.stdout.write(options.json === true ? renderJson(view) : renderDailyMarkdown(view, now));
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
