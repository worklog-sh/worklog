import path from 'node:path';
import { ENV, RC_FILE_NAME, type WorkLogConfig } from '../config/schema.js';
import { DEFAULT_TELEMETRY_ENDPOINT, TELEMETRY_ENDPOINT_ENV } from './constants.js';

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export type TelemetryStatusReason =
  | 'enabled'
  | 'config_disabled'
  | 'env_do_not_track'
  | 'env_no_telemetry'
  | 'env_telemetry_false'
  | 'env_ci';

export type TelemetryStatus = {
  readonly enabled: boolean;
  readonly reason: TelemetryStatusReason;
  readonly rcPath: string;
  readonly endpointConfigured: boolean;
};

const TRUE_VALUES = new Set(['1', 'true']);
const FALSE_VALUES = new Set(['0', 'false']);
const CI_ENV_VARS = ['CI', 'GITHUB_ACTIONS'] as const;

const trimmedEnv = (env: EnvRecord, name: string): string | undefined => {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
};

const isTruthyEnv = (env: EnvRecord, name: string): boolean => {
  const value = trimmedEnv(env, name);
  return value !== undefined && TRUE_VALUES.has(value.toLowerCase());
};

const isFalsyEnv = (env: EnvRecord, name: string): boolean => {
  const value = trimmedEnv(env, name);
  return value !== undefined && FALSE_VALUES.has(value.toLowerCase());
};

const expandHome = (value: string, homeDir: string): string => {
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(1));
  }
  return value;
};

/** Resolves the active ~/.worklogrc path, honoring WORKLOG_CONFIG when set. */
export const resolveRcPath = (env: EnvRecord, homeDir: string, cwd: string): string => {
  const custom = trimmedEnv(env, ENV.config);
  return custom === undefined
    ? path.join(homeDir, RC_FILE_NAME)
    : path.resolve(cwd, expandHome(custom, homeDir));
};

const LOOPBACK_HOST_RE = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i;
const PRIVATE_NON_LOOPBACK_HOST_RE = /^(?:0\.0\.0\.0|10\.\d+\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[::\]|\[::ffff:.*\]|\[fe[89ab][0-9a-f]:.*\]|\[f[cd][0-9a-f]{2}:.*\]|.*\.(?:internal|local|localhost|arpa))$/i;

/** Validates a telemetry endpoint URL: https-only (http allowed on loopback for local testing), no credentials or private LAN/metadata hosts. */
export const isSafeTelemetryEndpoint = (raw: string): boolean => {
  if (raw === '' || /[\u0000-\u001F\u007F\s]/.test(raw)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.hostname === '') {
    return false;
  }
  if (PRIVATE_NON_LOOPBACK_HOST_RE.test(parsed.hostname)) {
    return false;
  }
  if (parsed.protocol === 'https:') {
    return true;
  }
  return parsed.protocol === 'http:' && LOOPBACK_HOST_RE.test(parsed.hostname);
};

export const resolveTelemetryEndpoint = (env: EnvRecord): string | null => {
  const override = trimmedEnv(env, TELEMETRY_ENDPOINT_ENV);
  const candidate = override ?? DEFAULT_TELEMETRY_ENDPOINT.trim();
  return isSafeTelemetryEndpoint(candidate) ? candidate : null;
};

export const evaluateTelemetryStatus = (
  config: Pick<WorkLogConfig, 'telemetryEnabled'>,
  env: EnvRecord,
  homeDir: string,
  cwd: string,
): TelemetryStatus => {
  const rcPath = resolveRcPath(env, homeDir, cwd);
  const endpointConfigured = resolveTelemetryEndpoint(env) !== null;

  if (isTruthyEnv(env, ENV.doNotTrack)) {
    return { enabled: false, reason: 'env_do_not_track', rcPath, endpointConfigured };
  }
  if (isTruthyEnv(env, ENV.noTelemetry)) {
    return { enabled: false, reason: 'env_no_telemetry', rcPath, endpointConfigured };
  }
  if (isFalsyEnv(env, ENV.telemetry)) {
    return { enabled: false, reason: 'env_telemetry_false', rcPath, endpointConfigured };
  }
  if (CI_ENV_VARS.some((name) => isTruthyEnv(env, name))) {
    return { enabled: false, reason: 'env_ci', rcPath, endpointConfigured };
  }
  if (!config.telemetryEnabled) {
    return { enabled: false, reason: 'config_disabled', rcPath, endpointConfigured };
  }
  return { enabled: true, reason: 'enabled', rcPath, endpointConfigured };
};
