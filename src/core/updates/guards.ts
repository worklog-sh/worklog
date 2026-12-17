import { UPDATE_ENV, type CliUpdateContext, type McpUpdateContext, type UpdateEnvRecord } from './types.js';

const OPT_OUT_TRUE_VALUES = new Set(['1', 'true', 'yes']);
const DO_NOT_TRACK_TRUE_VALUES = new Set(['1', 'true']);
const CI_FALSE_VALUES = new Set(['', '0', 'false']);

const normalizeEnv = (value: string | undefined): string | undefined => {
  return value === undefined ? undefined : value.trim().toLowerCase();
};

const isOptOutEnabled = (value: string | undefined): boolean => {
  const normalized = normalizeEnv(value);
  return normalized !== undefined && OPT_OUT_TRUE_VALUES.has(normalized);
};

const isDoNotTrackEnabled = (value: string | undefined): boolean => {
  const normalized = normalizeEnv(value);
  return normalized !== undefined && DO_NOT_TRACK_TRUE_VALUES.has(normalized);
};

const isCiEnabled = (value: string | undefined): boolean => {
  const normalized = normalizeEnv(value);
  return normalized !== undefined && !CI_FALSE_VALUES.has(normalized);
};

const shouldSuppressCommon = (env: UpdateEnvRecord, updateCheckEnabled?: boolean): boolean => {
  if (env[UPDATE_ENV.source]?.trim() === 'git-hook') {
    return true;
  }
  if (isOptOutEnabled(env[UPDATE_ENV.noUpdateNotifier])) {
    return true;
  }
  if (isOptOutEnabled(env[UPDATE_ENV.worklogNoUpdateNotifier])) {
    return true;
  }
  if (isCiEnabled(env[UPDATE_ENV.ci])) {
    return true;
  }
  if (isDoNotTrackEnabled(env[UPDATE_ENV.doNotTrack])) {
    return true;
  }
  return updateCheckEnabled === false;
};

/** Evaluates CLI-only suppression rules including TTY and command checks. */
export const shouldSuppressCli = (
  ctx: Pick<CliUpdateContext, 'command' | 'updateCheckEnabled' | 'env' | 'isStderrTTY'>,
): boolean => {
  if (ctx.command === 'mcp') {
    return true;
  }
  const env = ctx.env ?? process.env;
  if (shouldSuppressCommon(env, ctx.updateCheckEnabled)) {
    return true;
  }
  const forced = env[UPDATE_ENV.forceCheck]?.trim() === '1';
  const isStderrTTY = ctx.isStderrTTY ?? Boolean(process.stderr.isTTY);
  return !isStderrTTY && !forced;
};

/** Evaluates MCP suppression rules (non-TTY stdio is allowed; mcpUpdateNotice applies). */
export const shouldSuppressMcp = (
  ctx: Pick<McpUpdateContext, 'updateCheckEnabled' | 'mcpUpdateNotice' | 'env'>,
): boolean => {
  const env = ctx.env ?? process.env;
  if (shouldSuppressCommon(env, ctx.updateCheckEnabled)) {
    return true;
  }
  return ctx.mcpUpdateNotice === false;
};
