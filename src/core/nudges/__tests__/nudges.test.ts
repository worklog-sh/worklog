import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NUDGE_ENV,
  NUDGE_STATE_FILE_NAME,
  STAR_PROMPT_ELIGIBLE_COMMANDS,
  STAR_PROMPT_LINE,
  STAR_PROMPT_MIN_ACTIVE_DAYS,
  formatLocalCalendarDay,
  maybeShowStarNudge,
  readNudgeState,
  resolveNudgeStatePath,
  writeNudgeStateAtomic,
} from '../index.js';

const tempDirs: string[] = [];
const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-nudges-'));
  tempDirs.push(dir);
  return dir;
};

const localNoonMs = (year: number, month: number, day: number): number => {
  return new Date(year, month - 1, day, 12, 0, 0).getTime();
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('nudges state & day tracking', () => {
  it('records distinct local days up to 5 and shows the star prompt once on day 5', () => {
    const homeDir = makeTempDir();
    const statePath = resolveNudgeStatePath({}, homeDir);
    expect(statePath).toBe(path.join(homeDir, '.worklog', NUDGE_STATE_FILE_NAME));

    const lines: string[] = [];
    const runDay = (day: number, command = 'status') => maybeShowStarNudge({
      command,
      isStderrTTY: true,
      structuredOutput: false,
      priorNoticeWritten: false,
      env: {},
      homeDir,
      now: () => localNoonMs(2026, 12, day),
      writeStderr: (line) => lines.push(line),
    });

    // Days 1..4 (with duplicate same-day run and weekend gap) do not display.
    expect(runDay(14, 'add')).toBe(false);
    expect(runDay(14, 'status')).toBe(false);
    expect(runDay(15, 'add')).toBe(false);
    expect(runDay(17, 'daily')).toBe(false);
    expect(runDay(18, 'done')).toBe(false);
    expect(lines).toEqual([]);
    expect(readNudgeState(statePath)).toEqual({
      activeDays: ['2026-12-14', '2026-12-15', '2026-12-17', '2026-12-18'],
      starPromptShownAt: null,
    });

    // Day 5 on a non-eligible command records the 5th day without showing.
    expect(runDay(21, 'add')).toBe(false);
    expect(lines).toEqual([]);
    expect(readNudgeState(statePath).activeDays).toHaveLength(STAR_PROMPT_MIN_ACTIVE_DAYS);
    expect(readNudgeState(statePath).starPromptShownAt).toBeNull();

    // Next eligible interactive command displays once and persists starPromptShownAt.
    expect(runDay(21, 'status')).toBe(true);
    expect(lines).toEqual([STAR_PROMPT_LINE]);
    expect(readNudgeState(statePath).starPromptShownAt).toBe(localNoonMs(2026, 12, 21));

    // Subsequent runs never display again and do not grow activeDays beyond 5.
    expect(runDay(22, 'done')).toBe(false);
    expect(runDay(23, 'daily')).toBe(false);
    expect(lines).toHaveLength(1);
    expect(readNudgeState(statePath).activeDays).toHaveLength(STAR_PROMPT_MIN_ACTIVE_DAYS);

    if (process.platform !== 'win32') {
      const mode = fs.statSync(statePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it.each([...STAR_PROMPT_ELIGIBLE_COMMANDS])('displays on eligible command "%s" once 5 active days exist', (command) => {
    const homeDir = makeTempDir();
    const statePath = resolveNudgeStatePath({}, homeDir);
    writeNudgeStateAtomic(statePath, {
      activeDays: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'],
      starPromptShownAt: null,
    });

    const lines: string[] = [];
    const shown = maybeShowStarNudge({
      command,
      isStderrTTY: true,
      structuredOutput: false,
      priorNoticeWritten: false,
      env: {},
      homeDir,
      now: () => localNoonMs(2026, 12, 18),
      writeStderr: (line) => lines.push(line),
    });

    expect(shown).toBe(true);
    expect(lines).toEqual([STAR_PROMPT_LINE]);
  });

  it('suppresses non-eligible commands, structured output, non-TTY, prior notices, CI, and opt-outs', () => {
    const baseDays = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
    const cases: Array<{
      readonly label: string;
      readonly command?: string;
      readonly starPromptEnabled?: boolean;
      readonly isStderrTTY?: boolean;
      readonly structuredOutput?: boolean;
      readonly priorNoticeWritten?: boolean;
      readonly env?: Record<string, string>;
    }> = [
      { label: 'mcp', command: 'mcp' },
      { label: 'init', command: 'init' },
      { label: 'add', command: 'add' },
      { label: 'handoff', command: 'handoff' },
      { label: 'read', command: 'read' },
      { label: 'non-TTY stderr', isStderrTTY: false },
      { label: 'structured JSON/JSONL', structuredOutput: true },
      { label: 'prior notice written', priorNoticeWritten: true },
      { label: 'starPromptEnabled=false', starPromptEnabled: false },
      { label: 'WORKLOG_NO_STAR_PROMPT=1', env: { [NUDGE_ENV.noStarPrompt]: '1' } },
      { label: 'WORKLOG_NO_STAR_PROMPT=true', env: { [NUDGE_ENV.noStarPrompt]: 'true' } },
      { label: 'WORKLOG_NO_STAR_PROMPT=yes', env: { [NUDGE_ENV.noStarPrompt]: 'yes' } },
      { label: 'DO_NOT_TRACK=1', env: { [NUDGE_ENV.doNotTrack]: '1' } },
      { label: 'CI=true', env: { [NUDGE_ENV.ci]: 'true' } },
      { label: 'GITHUB_ACTIONS=true', env: { [NUDGE_ENV.githubActions]: 'true' } },
      { label: 'git-hook source', env: { [NUDGE_ENV.source]: 'git-hook' } },
    ];

    for (const c of cases) {
      const homeDir = makeTempDir();
      const statePath = resolveNudgeStatePath({}, homeDir);
      writeNudgeStateAtomic(statePath, { activeDays: baseDays, starPromptShownAt: null });

      const lines: string[] = [];
      const shown = maybeShowStarNudge({
        command: c.command ?? 'status',
        ...(c.starPromptEnabled === undefined ? {} : { starPromptEnabled: c.starPromptEnabled }),
        isStderrTTY: c.isStderrTTY ?? true,
        structuredOutput: c.structuredOutput ?? false,
        priorNoticeWritten: c.priorNoticeWritten ?? false,
        env: c.env ?? {},
        homeDir,
        now: () => localNoonMs(2026, 12, 18),
        writeStderr: (line) => lines.push(line),
      });

      expect(shown, c.label).toBe(false);
      expect(lines, c.label).toEqual([]);
      expect(readNudgeState(statePath).starPromptShownAt, c.label).toBeNull();
    }
  });

  it('skips disk writes entirely in CI, mcp, git-hook, and opted-out runs', () => {
    const skipCases: Array<{ readonly command: string; readonly env: Record<string, string>; readonly enabled?: boolean }> = [
      { command: 'mcp', env: {} },
      { command: 'status', env: { [NUDGE_ENV.ci]: '1' } },
      { command: 'status', env: { [NUDGE_ENV.githubActions]: 'true' } },
      { command: 'status', env: { [NUDGE_ENV.source]: 'git-hook' } },
      { command: 'status', env: { [NUDGE_ENV.noStarPrompt]: '1' } },
      { command: 'status', env: { [NUDGE_ENV.doNotTrack]: '1' } },
      { command: 'status', env: {}, enabled: false },
    ];

    for (const c of skipCases) {
      const homeDir = makeTempDir();
      const statePath = resolveNudgeStatePath(c.env, homeDir);
      const shown = maybeShowStarNudge({
        command: c.command,
        ...(c.enabled === undefined ? {} : { starPromptEnabled: c.enabled }),
        isStderrTTY: true,
        structuredOutput: false,
        priorNoticeWritten: false,
        env: c.env,
        homeDir,
        now: () => localNoonMs(2026, 12, 22),
        writeStderr: () => {},
      });
      expect(shown).toBe(false);
      expect(fs.existsSync(statePath)).toBe(false);
    }
  });

  it('recovers from corrupt state files and fails safely on unwritable paths without showing', () => {
    const homeDir = makeTempDir();
    const statePath = resolveNudgeStatePath({}, homeDir);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, '{corrupt json', 'utf8');

    expect(readNudgeState(statePath)).toEqual({ activeDays: [], starPromptShownAt: null });

    const lines: string[] = [];
    const shown = maybeShowStarNudge({
      command: 'status',
      isStderrTTY: true,
      structuredOutput: false,
      priorNoticeWritten: false,
      env: {},
      homeDir,
      now: () => localNoonMs(2026, 12, 22),
      writeStderr: (line) => lines.push(line),
    });
    expect(shown).toBe(false);
    expect(readNudgeState(statePath).activeDays).toEqual([formatLocalCalendarDay(localNoonMs(2026, 12, 22))]);

    // Blocking parent file prevents directory creation -> returns false cleanly without printing.
    const blocker = path.join(homeDir, 'not-a-dir');
    fs.writeFileSync(blocker, 'x', 'utf8');
    const unwritable = maybeShowStarNudge({
      command: 'status',
      isStderrTTY: true,
      structuredOutput: false,
      priorNoticeWritten: false,
      env: { [NUDGE_ENV.statePath]: path.join(blocker, 'nudge-state.json') },
      homeDir,
      now: () => localNoonMs(2026, 12, 22),
      writeStderr: (line) => lines.push(line),
    });
    expect(unwritable).toBe(false);
    expect(lines).toEqual([]);
  });

  it('does not print when 5 active days exist but persisting starPromptShownAt fails', () => {
    const homeDir = makeTempDir();
    const statePath = resolveNudgeStatePath({}, homeDir);
    writeNudgeStateAtomic(statePath, {
      activeDays: ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04', '2020-01-05'],
      starPromptShownAt: null,
    });

    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw new Error('EACCES: read-only filesystem');
    });

    const lines: string[] = [];
    const shown = maybeShowStarNudge({
      command: 'status',
      isStderrTTY: true,
      structuredOutput: false,
      priorNoticeWritten: false,
      env: {},
      homeDir,
      now: () => localNoonMs(2026, 12, 22),
      writeStderr: (line) => lines.push(line),
    });

    expect(shown).toBe(false);
    expect(lines).toEqual([]);
    expect(readNudgeState(statePath).starPromptShownAt).toBeNull();
  });
});
