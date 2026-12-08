import {
  buildHandoffView,
  HANDOFF_MAX_LIMIT,
  type HandoffTarget,
  inferProjectFromCwd,
  type ReadTextFile,
  renderJson,
  type ViewStorage,
} from '../../core/views/index.js';
import { type CommandIO, EXIT_OK, nowFrom, parseFlags, parseLimit, reportError, UsageError } from './io.js';

export type HandoffOptions = { thread?: string; project?: string; limit?: number; json?: boolean };

/** Handoff needs cwd inference; tests inject `readFile` to avoid touching the disk. */
export type HandoffIO = CommandIO & { readFile?: ReadTextFile };

export const parseHandoffArgs = (argv: readonly string[]): HandoffOptions => {
  const values = parseFlags(argv, {
    thread: { type: 'string' },
    project: { type: 'string' },
    limit: { type: 'string' },
    json: { type: 'boolean' },
  });
  const limit = parseLimit(values.limit, HANDOFF_MAX_LIMIT);
  return {
    ...(values.thread === undefined ? {} : { thread: values.thread }),
    ...(values.project === undefined ? {} : { project: values.project }),
    ...(limit === undefined ? {} : { limit }),
    ...(values.json === undefined ? {} : { json: values.json }),
  };
};

const targetFor = (options: HandoffOptions, io: HandoffIO): HandoffTarget => {
  if (options.thread !== undefined && options.project !== undefined) {
    throw new UsageError('Use either --thread or --project, not both.');
  }
  if (options.thread !== undefined) {
    return { threadId: options.thread };
  }
  if (options.project !== undefined) {
    return { project: options.project };
  }
  return { inferredProject: inferProjectFromCwd(io.cwd ?? process.cwd(), io.readFile) };
};

/** `worklog handoff`: copy-ready Markdown (or JSON) for a fresh agent session. Returns the exit code. */
export const runHandoff = async (storage: ViewStorage, options: HandoffOptions, io: HandoffIO): Promise<number> => {
  try {
    const target = targetFor(options, io);
    const view = await buildHandoffView(
      storage,
      target,
      options.limit === undefined ? {} : { limit: options.limit },
      nowFrom(io),
    );
    io.stdout.write(options.json === true ? renderJson(view) : view.markdown);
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
