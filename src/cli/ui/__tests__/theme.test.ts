import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  ASCII_GLYPHS,
  UNICODE_GLYPHS,
  brandHeader,
  canPromptInteractively,
  createTheme,
  extractGlobalUiFlags,
  padEndVisible,
  padStartVisible,
  shouldUseColor,
  shouldUseUnicode,
  visibleLength,
  wrapVisible,
} from '../theme.js';

const TTY = { isTTY: true } as const;
const NON_TTY = { isTTY: false } as const;
const CLEAN_ENV: Record<string, string | undefined> = { LANG: 'en_US.UTF-8', TERM: 'xterm-256color' };

describe('shouldUseColor', () => {
  it('enables color only when stream is a TTY and all fail-closed checks pass', () => {
    expect(shouldUseColor(TTY, { command: 'daily', env: CLEAN_ENV })).toBe(true);
    expect(shouldUseColor(NON_TTY, { command: 'daily', env: CLEAN_ENV })).toBe(false);
    expect(shouldUseColor(undefined, { command: 'daily', env: CLEAN_ENV })).toBe(false);
  });

  it('evaluates stdout and stderr independently', () => {
    const stdoutColor = shouldUseColor(NON_TTY, { command: 'daily', env: CLEAN_ENV });
    const stderrColor = shouldUseColor(TTY, { command: 'daily', env: CLEAN_ENV });
    expect(stdoutColor).toBe(false);
    expect(stderrColor).toBe(true);
  });

  it('disables color for mcp, --json, --jsonl, --no-color, --plain, NO_COLOR, TERM=dumb, CI, and git-hook', () => {
    expect(shouldUseColor(TTY, { command: 'mcp', env: CLEAN_ENV })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'read', env: CLEAN_ENV, json: true })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'read', env: CLEAN_ENV, jsonl: true })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'daily', env: CLEAN_ENV, flags: { noColor: true } })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'daily', env: CLEAN_ENV, flags: { plain: true } })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, NO_COLOR: '1' } })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, TERM: 'dumb' } })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, CI: 'true' } })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, CI: '1' } })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, WORKLOG_SOURCE: 'git-hook' } })).toBe(false);
  });

  it('treats empty NO_COLOR and falsy CI values ("", "0", "false") as unset', () => {
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, NO_COLOR: '' } })).toBe(true);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, CI: '' } })).toBe(true);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, CI: '0' } })).toBe(true);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, CI: 'false' } })).toBe(true);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, CI: 'FALSE' } })).toBe(true);
  });

  it('allows --color and FORCE_COLOR=1 overrides when wrapped, except on hard-blocked paths', () => {
    expect(shouldUseColor(NON_TTY, { command: 'daily', env: CLEAN_ENV, flags: { color: true } })).toBe(true);
    expect(shouldUseColor(NON_TTY, { command: 'daily', env: { ...CLEAN_ENV, FORCE_COLOR: '1' } })).toBe(true);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, NO_COLOR: '1' }, flags: { color: true } })).toBe(true);

    // Explicit --no-color or --plain beats FORCE_COLOR=1 and --color.
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, FORCE_COLOR: '1' }, flags: { noColor: true } })).toBe(false);
    expect(shouldUseColor(TTY, { command: 'daily', env: { ...CLEAN_ENV, FORCE_COLOR: '1' }, flags: { plain: true } })).toBe(false);

    // Hard blocks can never be overridden by --color or FORCE_COLOR=1.
    for (const override of [
      { env: { ...CLEAN_ENV, FORCE_COLOR: '1' } },
      { env: CLEAN_ENV, flags: { color: true } },
    ]) {
      expect(shouldUseColor(TTY, { command: 'mcp', ...override })).toBe(false);
      expect(shouldUseColor(TTY, { command: 'read', json: true, ...override })).toBe(false);
      expect(shouldUseColor(TTY, { command: 'read', jsonl: true, ...override })).toBe(false);
      expect(shouldUseColor(TTY, {
        command: 'add',
        ...override,
        env: { ...override.env, WORKLOG_SOURCE: 'git-hook' },
      })).toBe(false);
    }
  });
});

describe('shouldUseUnicode', () => {
  it('enables UTF-8 glyphs on UTF-8 TTY locales and falls back to ASCII otherwise', () => {
    expect(shouldUseUnicode({ isTTY: true, env: { LANG: 'en_US.UTF-8' }, platform: 'linux' })).toBe(true);
    expect(shouldUseUnicode({ isTTY: true, env: { LC_ALL: 'C.utf8' }, platform: 'linux' })).toBe(true);
    expect(shouldUseUnicode({ isTTY: true, env: { LC_CTYPE: 'UTF-8' }, platform: 'darwin' })).toBe(true);
    expect(shouldUseUnicode({ isTTY: true, env: { LANG: 'C' }, platform: 'linux' })).toBe(false);
    expect(shouldUseUnicode({ isTTY: true, env: {}, platform: 'linux' })).toBe(false);
    expect(shouldUseUnicode({ isTTY: false, colorEnabled: false, env: { LANG: 'en_US.UTF-8' }, platform: 'linux' })).toBe(false);
    expect(shouldUseUnicode({ isTTY: true, flags: { plain: true }, env: { LANG: 'en_US.UTF-8' }, platform: 'linux' })).toBe(false);
  });

  it('allows UTF-8 glyphs on Windows when WT_SESSION or TERM_PROGRAM is present', () => {
    expect(shouldUseUnicode({ isTTY: true, env: { WT_SESSION: 'abc' }, platform: 'win32' })).toBe(true);
    expect(shouldUseUnicode({ isTTY: true, env: { TERM_PROGRAM: 'vscode' }, platform: 'win32' })).toBe(true);
    expect(shouldUseUnicode({ isTTY: true, env: {}, platform: 'win32' })).toBe(false);
  });

  it('exposes complete Unicode and ASCII glyph fallbacks through createTheme', () => {
    const unicodeTheme = createTheme({ stream: TTY, env: CLEAN_ENV, platform: 'darwin' });
    expect(unicodeTheme.unicode).toBe(true);
    expect(unicodeTheme.glyphs).toEqual(UNICODE_GLYPHS);

    const asciiTheme = createTheme({ stream: TTY, env: { LANG: 'C' }, platform: 'linux' });
    expect(asciiTheme.unicode).toBe(false);
    expect(asciiTheme.glyphs).toEqual(ASCII_GLYPHS);
  });
});

describe('canPromptInteractively', () => {
  it('requires both stdin and stdout TTY and respects CI, git-hook, mcp, json, jsonl, and --plain', () => {
    expect(canPromptInteractively({ command: 'use', stdin: TTY, stdout: TTY, env: CLEAN_ENV })).toBe(true);
    expect(canPromptInteractively({ command: 'use', stdin: NON_TTY, stdout: TTY, env: CLEAN_ENV })).toBe(false);
    expect(canPromptInteractively({ command: 'use', stdin: TTY, stdout: NON_TTY, env: CLEAN_ENV })).toBe(false);
    expect(canPromptInteractively({ command: 'use', stdin: TTY, stdout: TTY, env: { ...CLEAN_ENV, CI: 'true' } })).toBe(false);
    expect(canPromptInteractively({ command: 'use', stdin: TTY, stdout: TTY, env: { ...CLEAN_ENV, WORKLOG_SOURCE: 'git-hook' } })).toBe(false);
    expect(canPromptInteractively({ command: 'mcp', stdin: TTY, stdout: TTY, env: CLEAN_ENV })).toBe(false);
    expect(canPromptInteractively({ command: 'use', stdin: TTY, stdout: TTY, env: CLEAN_ENV, json: true })).toBe(false);
    expect(canPromptInteractively({ command: 'use', stdin: TTY, stdout: TTY, env: CLEAN_ENV, jsonl: true })).toBe(false);
    expect(canPromptInteractively({ command: 'use', stdin: TTY, stdout: TTY, env: CLEAN_ENV, flags: { plain: true } })).toBe(false);
  });
});

describe('extractGlobalUiFlags', () => {
  it('extracts --color, --no-color, and --plain before -- while leaving everything after -- untouched', () => {
    expect(extractGlobalUiFlags(['--no-color', 'daily', '--plain'])).toEqual({
      argv: ['daily'],
      flags: { noColor: true, plain: true },
    });
    expect(extractGlobalUiFlags(['--', '--no-color', '--plain', 'literal note'])).toEqual({
      argv: ['--', '--no-color', '--plain', 'literal note'],
      flags: {},
    });
    expect(extractGlobalUiFlags(['Fix --no-color parsing', '-p', 'demo', '--color'])).toEqual({
      argv: ['Fix --no-color parsing', '-p', 'demo'],
      flags: { color: true },
    });
  });
});

describe('ANSI-safe width, alignment, and palette helpers', () => {
  it('measures and pads styled text without letting escape sequences skew alignment', () => {
    const theme = createTheme({ stream: TTY, env: CLEAN_ENV, platform: 'darwin' });
    const blocked = theme.blocked(`${theme.glyphs.dot} BLOCKED`);
    const progress = theme.inProgress(`${theme.glyphs.dot} IN PROGRESS`);

    expect(blocked).toMatch(/\x1b\[[0-9;]*m/);
    expect(visibleLength(blocked)).toBe('● BLOCKED'.length);
    expect(visibleLength(progress)).toBe('● IN PROGRESS'.length);

    const paddedBlocked = padEndVisible(blocked, 14);
    const paddedProgress = padEndVisible(progress, 14);
    expect(visibleLength(paddedBlocked)).toBe(14);
    expect(visibleLength(paddedProgress)).toBe(14);
    expect(stripVTControlCharacters(paddedBlocked)).toBe('● BLOCKED     ');
    expect(stripVTControlCharacters(paddedProgress)).toBe('● IN PROGRESS ');
    expect(visibleLength(padStartVisible(blocked, 14))).toBe(14);
  });

  it('wraps styled lines cleanly by printable width and highlights [REDACTED] tokens', () => {
    const theme = createTheme({ stream: TTY, env: CLEAN_ENV, platform: 'darwin' });
    const wrapped = wrapVisible(`${theme.accent('alpha')} ${theme.bold('beta')} ${theme.dim('gamma')}`, 11, '  ');
    const lines = wrapped.split('\n');
    expect(lines).toHaveLength(2);
    expect(stripVTControlCharacters(lines[0] ?? '')).toBe('alpha beta');
    expect(stripVTControlCharacters(lines[1] ?? '')).toBe('  gamma');

    const scrubbed = theme.highlightRedacted('Rotated [REDACTED] and [REDACTED:token]');
    expect(scrubbed).toMatch(/\x1b\[[0-9;]*m\[REDACTED\]/);
    expect(scrubbed).toMatch(/\x1b\[[0-9;]*m\[REDACTED:token\]/);
    expect(stripVTControlCharacters(scrubbed)).toBe('Rotated [REDACTED] and [REDACTED:token]');

    const header = brandHeader(theme, 'daily', '0.1.2');
    expect(stripVTControlCharacters(header)).toBe('WorkLog_ daily v0.1.2');
  });
});
