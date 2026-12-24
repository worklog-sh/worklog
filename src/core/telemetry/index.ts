import fs from 'node:fs';
import os from 'node:os';
import type { WorkLogConfig } from '../config/schema.js';
import { maybeShowTelemetryNotice } from './notice.js';
import { evaluateTelemetryStatus, resolveTelemetryEndpoint, type EnvRecord } from './opt-out.js';
import { buildTelemetryPayload, type TelemetryExtras } from './payload.js';
import { sendTelemetry, type TelemetryFetch } from './transport.js';

let cachedPackageVersion: string | undefined;

const defaultCliVersion = (): string => {
  if (cachedPackageVersion !== undefined) {
    return cachedPackageVersion;
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
    const version = typeof raw === 'object' && raw !== null && 'version' in raw ? raw.version : undefined;
    cachedPackageVersion = typeof version === 'string' ? version : '0.0.0';
  } catch {
    cachedPackageVersion = '0.0.0';
  }
  return cachedPackageVersion;
};

export {
  DEFAULT_TELEMETRY_ENDPOINT,
  TELEMETRY_AGENTS,
  TELEMETRY_BASE_FIELDS,
  TELEMETRY_COMMANDS,
  TELEMETRY_ENDPOINT_ENV,
  TELEMETRY_FIELDS,
  TELEMETRY_MCP_TOOLS,
  TELEMETRY_NOTICE_FILE,
  TELEMETRY_NOTICE_LINE,
  TELEMETRY_OPTIONAL_FIELDS,
  TELEMETRY_TIMEOUT_MS,
} from './constants.js';
export { isTelemetryAgent, normalizeAgentName, type TelemetryAgent } from './agents.js';
export { maybeShowTelemetryNotice, noticeMarkerPath, type TelemetryNoticeOptions } from './notice.js';
export {
  evaluateTelemetryStatus,
  isSafeTelemetryEndpoint,
  resolveRcPath,
  resolveTelemetryEndpoint,
  type EnvRecord,
  type TelemetryStatus,
  type TelemetryStatusReason,
} from './opt-out.js';
export {
  buildTelemetryPayload,
  isAllowedTelemetryCommand,
  isTelemetryMcpTool,
  type PayloadEnvironment,
  type TelemetryCommand,
  type TelemetryExtras,
  type TelemetryMcpTool,
  type TelemetryPayload,
} from './payload.js';
export { updateTelemetryPreference, type UpdateRcOptions } from './rc-store.js';
export { sendTelemetry, type SendTelemetryOptions, type TelemetryFetch } from './transport.js';

export type TelemetryDeps = {
  readonly env?: EnvRecord;
  readonly homeDir?: string;
  readonly cwd?: string;
  readonly cliVersion?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly nodeVersion?: string;
  readonly writeStderr?: (line: string) => void;
  readonly fetchImpl?: TelemetryFetch;
  readonly timeoutMs?: number;
  readonly extras?: TelemetryExtras;
};

/** Records one anonymous CLI/MCP command event if enabled; fire-and-forget and never throws. */
export const recordCliTelemetry = (
  commandName: string,
  config: Pick<WorkLogConfig, 'telemetryEnabled'>,
  deps: TelemetryDeps = {},
): void => {
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? os.homedir();
  const cwd = deps.cwd ?? process.cwd();
  const status = evaluateTelemetryStatus(config, env, homeDir, cwd);

  maybeShowTelemetryNotice({
    command: commandName,
    optedOut: !status.enabled,
    homeDir,
    writeStderr: deps.writeStderr ?? ((line) => process.stderr.write(`${line}\n`)),
  });

  if (!status.enabled) {
    return;
  }

  const payload = buildTelemetryPayload(commandName, {
    cliVersion: deps.cliVersion ?? defaultCliVersion(),
    os: deps.platform ?? process.platform,
    arch: deps.arch ?? process.arch,
    nodeVersion: deps.nodeVersion ?? process.version,
  }, deps.extras);
  if (payload === null) {
    return;
  }

  const endpoint = resolveTelemetryEndpoint(env);
  if (endpoint === null) {
    return;
  }

  void sendTelemetry({
    endpoint,
    payload,
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
    ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
  });
};
