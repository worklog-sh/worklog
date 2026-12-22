import {
  NUDGE_ENV,
  STAR_PROMPT_ELIGIBLE_COMMANDS,
  type CliStarNudgeContext,
  type NudgeEnvRecord,
  type StarPromptEligibleCommand,
} from './types.js';

const OPT_OUT_TRUE_VALUES = new Set(['1', 'true', 'yes']);
const DO_NOT_TRACK_TRUE_VALUES = new Set(['1', 'true']);
const CI_FALSE_VALUES = new Set(['', '0', 'false']);
const ELIGIBLE_COMMAND_SET: ReadonlySet<string> = new Set(STAR_PROMPT_ELIGIBLE_COMMANDS);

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

export const isEligibleStarPromptCommand = (command: string): command is StarPromptEligibleCommand => {
  return ELIGIBLE_COMMAND_SET.has(command);
};

/** Skips both day recording and display in MCP, CI, legacy git-hook, or explicit opt-out contexts. */
export const shouldSkipDayTracking = (
  command: string,
  env: NudgeEnvRecord,
  starPromptEnabled?: boolean,
): boolean => {
  if (command === 'mcp') {
    return true;
  }
  if (starPromptEnabled === false) {
    return true;
  }
  if (env[NUDGE_ENV.source]?.trim() === 'git-hook') {
    return true;
  }
  if (isCiEnabled(env[NUDGE_ENV.ci]) || isCiEnabled(env[NUDGE_ENV.githubActions])) {
    return true;
  }
  return isOptOutEnabled(env[NUDGE_ENV.noStarPrompt]) || isDoNotTrackEnabled(env[NUDGE_ENV.doNotTrack]);
};

/** Evaluates all display suppression rules for the one-time star prompt. */
export const shouldSuppressStarPrompt = (
  ctx: Pick<
    CliStarNudgeContext,
    'command' | 'starPromptEnabled' | 'isStderrTTY' | 'structuredOutput' | 'priorNoticeWritten' | 'env'
  >,
): boolean => {
  const env = ctx.env ?? process.env;
  if (shouldSkipDayTracking(ctx.command, env, ctx.starPromptEnabled)) {
    return true;
  }
  if (!isEligibleStarPromptCommand(ctx.command)) {
    return true;
  }
  return !ctx.isStderrTTY || ctx.structuredOutput || ctx.priorNoticeWritten;
};
