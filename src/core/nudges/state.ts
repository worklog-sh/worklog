import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NUDGE_ENV,
  NUDGE_STATE_FILE_NAME,
  STAR_PROMPT_MIN_ACTIVE_DAYS,
  type NudgeEnvRecord,
  type NudgeState,
} from './types.js';

const STATE_FILE_MODE = 0o600;
const LOCAL_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const readTimestamp = (value: unknown): number | null => {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
};

const readActiveDays = (value: unknown): readonly string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && LOCAL_DAY_RE.test(item) && !unique.includes(item)) {
      unique.push(item);
      if (unique.length >= STAR_PROMPT_MIN_ACTIVE_DAYS) {
        break;
      }
    }
  }
  return unique;
};

/** Formats an epoch timestamp as a local YYYY-MM-DD calendar date. */
export const formatLocalCalendarDay = (nowMs: number): string => {
  const date = new Date(nowMs);
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const emptyNudgeState = (): NudgeState => ({
  activeDays: [],
  starPromptShownAt: null,
});

export const resolveNudgeStatePath = (
  env: NudgeEnvRecord = process.env,
  homeDir: string = os.homedir(),
): string => {
  const override = env[NUDGE_ENV.statePath]?.trim();
  if (override !== undefined && override !== '') {
    return path.resolve(override);
  }
  return path.join(homeDir, '.worklog', NUDGE_STATE_FILE_NAME);
};

/** Reads local nudge state safely, returning an empty state on missing or corrupt files. */
export const readNudgeState = (statePath: string): NudgeState => {
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return emptyNudgeState();
    }
    return {
      activeDays: readActiveDays(parsed.activeDays),
      starPromptShownAt: readTimestamp(parsed.starPromptShownAt),
    };
  } catch {
    return emptyNudgeState();
  }
};

export const writeNudgeStateAtomic = (statePath: string, state: NudgeState): boolean => {
  const tempPath = `${statePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: STATE_FILE_MODE,
      flag: 'wx',
    });
    if (process.platform !== 'win32') {
      fs.chmodSync(tempPath, STATE_FILE_MODE);
    }
    fs.renameSync(tempPath, statePath);
    return true;
  } catch {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup errors in read-only or locked directories.
    }
    return false;
  }
};

/** Re-reads the latest state before applying an atomic merge; returns merged state and write status. */
export const mergeNudgeState = (
  statePath: string,
  patchFn: (current: NudgeState) => Partial<NudgeState> | null,
): { readonly state: NudgeState; readonly written: boolean } => {
  const current = readNudgeState(statePath);
  const patch = patchFn(current);
  if (patch === null) {
    return { state: current, written: false };
  }
  const merged: NudgeState = {
    activeDays: patch.activeDays !== undefined ? readActiveDays(patch.activeDays) : current.activeDays,
    starPromptShownAt: patch.starPromptShownAt !== undefined
      ? readTimestamp(patch.starPromptShownAt)
      : current.starPromptShownAt,
  };
  const written = writeNudgeStateAtomic(statePath, merged);
  return { state: written ? merged : current, written };
};
