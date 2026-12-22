import { isEligibleStarPromptCommand, shouldSkipDayTracking, shouldSuppressStarPrompt } from './guards.js';
import {
  emptyNudgeState,
  formatLocalCalendarDay,
  mergeNudgeState,
  readNudgeState,
  resolveNudgeStatePath,
  writeNudgeStateAtomic,
} from './state.js';
import {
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
    const current = readNudgeState(statePath);
    if (current.starPromptShownAt !== null) {
      return false;
    }

    const now = (ctx.now ?? (() => Date.now()))();
    const today = formatLocalCalendarDay(now);
    let activeDays = current.activeDays;

    if (!activeDays.includes(today) && activeDays.length < STAR_PROMPT_MIN_ACTIVE_DAYS) {
      const updated = mergeNudgeState(statePath, (latest) => {
        if (latest.starPromptShownAt !== null) {
          return null;
        }
        if (latest.activeDays.includes(today) || latest.activeDays.length >= STAR_PROMPT_MIN_ACTIVE_DAYS) {
          return null;
        }
        return { activeDays: [...latest.activeDays, today] };
      });
      if (updated.state.starPromptShownAt !== null) {
        return false;
      }
      activeDays = updated.state.activeDays;
    }

    if (activeDays.length < STAR_PROMPT_MIN_ACTIVE_DAYS || shouldSuppressStarPrompt(ctx)) {
      return false;
    }

    const marked = mergeNudgeState(statePath, (latest) => {
      if (latest.starPromptShownAt !== null || latest.activeDays.length < STAR_PROMPT_MIN_ACTIVE_DAYS) {
        return null;
      }
      return { starPromptShownAt: now };
    });
    if (!marked.written) {
      return false;
    }

    ctx.writeStderr(STAR_PROMPT_LINE);
    return true;
  } catch {
    return false;
  }
};
