import { TELEMETRY_COMMANDS } from './constants.js';

export type TelemetryCommand = (typeof TELEMETRY_COMMANDS)[number];

/** Strictly allowlisted payload; never includes repo, path, summary, branch, or user ID. */
export type TelemetryPayload = {
  readonly event: 'cli_command';
  readonly command: TelemetryCommand;
  readonly cliVersion: string;
  readonly os: NodeJS.Platform;
  readonly arch: string;
  readonly nodeVersion: string;
};

export type PayloadEnvironment = {
  readonly cliVersion: string;
  readonly os: NodeJS.Platform;
  readonly arch: string;
  readonly nodeVersion: string;
};

const COMMAND_SET: ReadonlySet<string> = new Set(TELEMETRY_COMMANDS);

export const isAllowedTelemetryCommand = (command: string): command is TelemetryCommand => {
  return COMMAND_SET.has(command);
};

/** Returns a strictly allowlisted payload, or null when the command is not in the allowlist. */
export const buildTelemetryPayload = (
  command: string,
  env: PayloadEnvironment,
): TelemetryPayload | null => {
  if (!isAllowedTelemetryCommand(command)) {
    return null;
  }
  return {
    event: 'cli_command',
    command,
    cliVersion: env.cliVersion,
    os: env.os,
    arch: env.arch,
    nodeVersion: env.nodeVersion,
  };
};
