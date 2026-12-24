import { isTelemetryAgent, type TelemetryAgent } from './agents.js';
import { TELEMETRY_COMMANDS, TELEMETRY_MCP_TOOLS } from './constants.js';

export type TelemetryCommand = (typeof TELEMETRY_COMMANDS)[number];
export type TelemetryMcpTool = (typeof TELEMETRY_MCP_TOOLS)[number];

/** Optional enum-only context attached to specific commands. */
export type TelemetryExtras = {
  readonly agent?: TelemetryAgent;
  readonly tool?: TelemetryMcpTool;
  readonly agents?: readonly TelemetryAgent[];
};

/** Strictly allowlisted payload; never includes repo, path, summary, branch, or user ID. */
export type TelemetryPayload = {
  readonly event: 'cli_command';
  readonly command: TelemetryCommand;
  readonly cliVersion: string;
  readonly os: NodeJS.Platform;
  readonly arch: string;
  readonly nodeVersion: string;
  readonly agent?: TelemetryAgent;
  readonly tool?: TelemetryMcpTool;
  readonly agents?: readonly TelemetryAgent[];
};

export type PayloadEnvironment = {
  readonly cliVersion: string;
  readonly os: NodeJS.Platform;
  readonly arch: string;
  readonly nodeVersion: string;
};

const COMMAND_SET: ReadonlySet<string> = new Set(TELEMETRY_COMMANDS);
const MCP_TOOL_SET: ReadonlySet<string> = new Set(TELEMETRY_MCP_TOOLS);
const AGENT_COMMANDS: ReadonlySet<string> = new Set(['mcp', 'mcp_tool']);

export const isAllowedTelemetryCommand = (command: string): command is TelemetryCommand => {
  return COMMAND_SET.has(command);
};

export const isTelemetryMcpTool = (value: unknown): value is TelemetryMcpTool => {
  return typeof value === 'string' && MCP_TOOL_SET.has(value);
};

/** Keeps only the extras allowed for this command; returns null when a required extra is missing. */
const resolveExtras = (
  command: TelemetryCommand,
  extras: TelemetryExtras,
): Pick<TelemetryPayload, 'agent' | 'tool' | 'agents'> | null => {
  const agent = AGENT_COMMANDS.has(command) && isTelemetryAgent(extras.agent) ? extras.agent : undefined;
  const tool = command === 'mcp_tool' && isTelemetryMcpTool(extras.tool) ? extras.tool : undefined;
  if (command === 'mcp_tool' && tool === undefined) {
    return null;
  }
  const agents = command === 'init' && Array.isArray(extras.agents)
    ? [...new Set(extras.agents.filter(isTelemetryAgent))].sort()
    : undefined;
  return {
    ...(agent === undefined ? {} : { agent }),
    ...(tool === undefined ? {} : { tool }),
    ...(agents === undefined ? {} : { agents }),
  };
};

/** Returns a strictly allowlisted payload, or null when the command or its required extras are invalid. */
export const buildTelemetryPayload = (
  command: string,
  env: PayloadEnvironment,
  extras: TelemetryExtras = {},
): TelemetryPayload | null => {
  if (!isAllowedTelemetryCommand(command)) {
    return null;
  }
  const resolved = resolveExtras(command, extras);
  if (resolved === null) {
    return null;
  }
  return {
    event: 'cli_command',
    command,
    cliVersion: env.cliVersion,
    os: env.os,
    arch: env.arch,
    nodeVersion: env.nodeVersion,
    ...resolved,
  };
};
