import { shouldSkipDayTracking, shouldSuppressStarPrompt } from './guards.js';
import {
  formatLocalCalendarDay,
  mergeNudgeState,
  readNudgeState,
  resolveNudgeStatePath,
} from './state.js';
import {
  STAR_PROMPT_LINE,
  STAR_PROMPT_MIN_ACTIVE_DAYS,
  type CliStarNudgeContext,
} from './types.js';

export { isEligibleStarPromptCommand, shouldSkipDayTracking, shouldSuppressStarPrompt } from './guards.js';
export {
  emptyNudgeState,
  formatLocalCalendarDay,
  mergeNudgeState,
  readNudgeState,
  resolveNudgeStatePath,
  writeNudgeStateAtomic,
} from './state.js';
export {
  GITHUB_REPO_URL,
  NUDGE_ENV,
  NUDGE_STATE_FILE_NAME,
  STAR_PROMPT_ELIGIBLE_COMMANDS,
  STAR_PROMPT_LINE,
  STAR_PROMPT_MIN_ACTIVE_DAYS,
  type CliStarNudgeContext,
  type NudgeEnvRecord,
  type NudgeState,
  type StarPromptEligibleCommand,
} from './types.js';

/** Records today's active CLI day and prints the one-time star nudge if eligible. Returns true iff shown. */
export const maybeShowStarNudge = (ctx: CliStarNudgeContext): boolean => {
  try {
    const env = ctx.env ?? process.env;
    if (shouldSkipDayTracking(ctx.command, env, ctx.starPromptEnabled)) {
      return false;
    }

    const statePath = resolveNudgeStatePath(env, ctx.homeDir);
    if (readNudgeState(statePath).starPromptShownAt !== null) {
      return false;
    }

    const now = (ctx.now ?? (() => Date.now()))();
    const today = formatLocalCalendarDay(now);
    const suppressed = shouldSuppressStarPrompt(ctx);
    let willShow = false;

    const updated = mergeNudgeState(statePath, (latest) => {
      if (latest.starPromptShownAt !== null) {
        return null;
      }
      const needsDay = !latest.activeDays.includes(today) && latest.activeDays.length < STAR_PROMPT_MIN_ACTIVE_DAYS;
      const nextDays = needsDay ? [...latest.activeDays, today] : latest.activeDays;
      const shouldShowNow = !suppressed && nextDays.length >= STAR_PROMPT_MIN_ACTIVE_DAYS;
      if (!needsDay && !shouldShowNow) {
        return null;
      }
      willShow = shouldShowNow;
      return {
        ...(needsDay ? { activeDays: nextDays } : {}),
        ...(shouldShowNow ? { starPromptShownAt: now } : {}),
      };
    });

    if (!willShow || !updated.written) {
      return false;
    }

    ctx.writeStderr(STAR_PROMPT_LINE);
    return true;
  } catch {
    return false;
  }
};
