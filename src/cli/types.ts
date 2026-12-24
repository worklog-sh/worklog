import type { ParseArgsConfig } from 'node:util';
import type { AppContext, ConfigOverrides, TelemetryExtras, WorkLogConfig } from '../core/index.js';
import type { CliUiFlags, ThreadPickerIO } from './ui/index.js';

export type CliIO = {
  stdout(line: string): void;
  stderr(line: string): void;
};

export type CliEnv = {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly io: CliIO;
  readonly isStdoutTTY?: boolean;
  readonly isStderrTTY?: boolean;
  readonly isStdinTTY?: boolean;
  readonly columns?: number;
  readonly uiFlags?: CliUiFlags;
  readonly pickerIo?: ThreadPickerIO;
  readonly argv1?: string;
};

/** Injected so tests can swap the config loader and storage. */
export type CommandServices = {
  loadConfig(overrides?: ConfigOverrides): WorkLogConfig;
  openApp(config: WorkLogConfig): Promise<AppContext>;
};

export type CommandContext = CliEnv & CommandServices;

export type ParsedArgs = {
  readonly values: Readonly<Record<string, string | boolean | Array<string | boolean> | undefined>>;
  readonly positionals: readonly string[];
};

/** Optional post-run data a command hands back to the router (enum-only telemetry context). */
export type CommandRunResult = {
  readonly telemetry?: TelemetryExtras;
};

export type CommandHandler = {
  /** Full text printed for `<command> --help`. */
  readonly help: string;
  /** `-h/--help` is added by the router. */
  readonly options: NonNullable<ParseArgsConfig['options']>;
  readonly allowPositionals: boolean;
  run(ctx: CommandContext, args: ParsedArgs): Promise<void | CommandRunResult>;
};

/** Registry row; `load` is lazy so help and version never load storage. */
export type CommandEntry = {
  readonly name: string;
  readonly aliases?: readonly string[];
  /** Shown in `worklog --help`, e.g. `add "<note>"`. */
  readonly usage: string;
  readonly summary: string;
  readonly load: () => Promise<CommandHandler>;
};
