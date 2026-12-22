export const NUDGE_STATE_FILE_NAME = 'nudge-state.json';
export const STAR_PROMPT_MIN_ACTIVE_DAYS = 5;

export const STAR_PROMPT_ELIGIBLE_COMMANDS = [
  'done',
  'daily',
  'status',
  'recap',
] as const;

export type StarPromptEligibleCommand = (typeof STAR_PROMPT_ELIGIBLE_COMMANDS)[number];

export const GITHUB_REPO_URL = 'https://github.com/worklog-sh/worklog';

export const STAR_PROMPT_LINE =
  `★ Finding WorkLog useful? A GitHub star helps others discover it: ${GITHUB_REPO_URL} (shown once)`;

export const NUDGE_ENV = {
  noStarPrompt: 'WORKLOG_NO_STAR_PROMPT',
  statePath: 'WORKLOG_NUDGE_STATE_PATH',
  ci: 'CI',
  githubActions: 'GITHUB_ACTIONS',
  doNotTrack: 'DO_NOT_TRACK',
  source: 'WORKLOG_SOURCE',
} as const;

export type NudgeEnvRecord = Readonly<Record<string, string | undefined>>;

export type NudgeState = {
  /** Distinct local YYYY-MM-DD dates (capped at STAR_PROMPT_MIN_ACTIVE_DAYS). */
  readonly activeDays: readonly string[];
  /** Epoch ms when the star prompt was shown; null until shown once. */
  readonly starPromptShownAt: number | null;
};

export type CliStarNudgeContext = {
  readonly command: string;
  readonly starPromptEnabled?: boolean;
  readonly isStderrTTY: boolean;
  readonly structuredOutput: boolean;
  readonly priorNoticeWritten: boolean;
  readonly env?: NudgeEnvRecord;
  readonly homeDir?: string;
  readonly now?: () => number;
  readonly writeStderr: (line: string) => void;
};
