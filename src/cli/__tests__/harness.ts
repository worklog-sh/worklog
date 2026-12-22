import { InMemoryStorageAdapter } from '../../storage/memory-adapter.js';
import type { AppContext } from '../../core/app.js';
import type { WorkLogConfig } from '../../core/config/index.js';
import { createThreadService } from '../../core/thread-service.js';
import { runCli, type RunCliOptions } from '../router.js';
import type { CliEnv } from '../types.js';

export const TEST_CONFIG: WorkLogConfig = {
  dbPath: ':memory:',
  archiveAfterDays: 14,
  telemetryEnabled: false,
  starPromptEnabled: false,
  redact: true,
};

type HarnessRunOptions = RunCliOptions & Partial<Pick<
  CliEnv,
  'cwd' | 'env' | 'homeDir' | 'isStdoutTTY' | 'isStderrTTY' | 'isStdinTTY' | 'columns' | 'pickerIo'
>>;

/** Runs the CLI in-process against one shared memory adapter. */
export const createHarness = (config: WorkLogConfig = TEST_CONFIG) => {
  const storage = new InMemoryStorageAdapter();
  const ready = storage.init();
  let ids = 0;
  const openApp = async (): Promise<AppContext> => {
    await ready;
    return {
      config,
      storage,
      threads: createThreadService({ storage, newId: () => `id-${(ids += 1)}` }),
      close: async () => {},
    };
  };

  const run = async (
    argv: readonly string[],
    options: HarnessRunOptions = {},
  ) => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runCli(
      {
        argv,
        cwd: options.cwd ?? process.cwd(),
        env: options.env ?? {},
        homeDir: options.homeDir ?? process.cwd(),
        io: { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
        ...(options.isStdoutTTY === undefined ? {} : { isStdoutTTY: options.isStdoutTTY }),
        ...(options.isStderrTTY === undefined ? {} : { isStderrTTY: options.isStderrTTY }),
        ...(options.isStdinTTY === undefined ? {} : { isStdinTTY: options.isStdinTTY }),
        ...(options.columns === undefined ? {} : { columns: options.columns }),
        ...(options.pickerIo === undefined ? {} : { pickerIo: options.pickerIo }),
      },
      { ...options, services: { loadConfig: () => config, openApp, ...options.services } },
    );
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  };

  return { storage, run };
};
