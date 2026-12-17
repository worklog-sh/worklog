import { stripVTControlCharacters, styleText } from 'node:util';

export type CliUiFlags = {
  readonly color?: boolean;
  readonly noColor?: boolean;
  readonly plain?: boolean;
};

export type ColorStream = {
  readonly isTTY?: boolean;
};

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export type UiGateOptions = {
  readonly command?: string;
  readonly env?: EnvRecord;
  readonly flags?: CliUiFlags;
  readonly json?: boolean;
  readonly jsonl?: boolean;
};

export type UnicodeGateOptions = {
  readonly env?: EnvRecord;
  readonly flags?: CliUiFlags;
  readonly isTTY?: boolean;
  readonly colorEnabled?: boolean;
  readonly platform?: NodeJS.Platform;
};

export type InteractiveGateOptions = UiGateOptions & {
  readonly stdin?: ColorStream;
  readonly stdout?: ColorStream;
};

export type GlyphSet = {
  readonly dot: string;
  readonly check: string;
  readonly branch: string;
  readonly pointer: string;
  readonly divider: string;
  readonly bullet: string;
};

export type Theme = {
  readonly color: boolean;
  readonly unicode: boolean;
  readonly columns: number;
  readonly glyphs: GlyphSet;
  brand(): string;
  accent(text: string): string;
  accentBold(text: string): string;
  bold(text: string): string;
  dim(text: string): string;
  blocked(text: string): string;
  stale(text: string): string;
  inProgress(text: string): string;
  completed(text: string): string;
  success(text: string): string;
  warning(text: string): string;
  redacted(text: string): string;
  highlightRedacted(text: string): string;
};

export type CreateThemeOptions = UiGateOptions & {
  readonly stream?: ColorStream;
  readonly columns?: number;
  readonly platform?: NodeJS.Platform;
};

export const UNICODE_GLYPHS: GlyphSet = {
  dot: '●',
  check: '✔',
  branch: '↳',
  pointer: '▸',
  divider: '─',
  bullet: '•',
};

export const ASCII_GLYPHS: GlyphSet = {
  dot: '*',
  check: 'v',
  branch: '->',
  pointer: '>',
  divider: '-',
  bullet: '|',
};

const CI_FALSE_VALUES = new Set(['', '0', 'false']);
const FORCE_COLOR_TRUE_VALUES = new Set(['1', '2', '3', 'true']);
const REDACTED_TOKEN_RE = /\[REDACTED(?::[^\]]+)?\]/g;
const DEFAULT_COLUMNS = 80;

const normalizeEnv = (value: string | undefined): string | undefined => {
  return value === undefined ? undefined : value.trim().toLowerCase();
};

/** Matches `src/core/updates/guards.ts`: CI is falsy only when unset, "", "0", or "false". */
export const isCiEnv = (env: EnvRecord = process.env): boolean => {
  const normalized = normalizeEnv(env.CI);
  return normalized !== undefined && !CI_FALSE_VALUES.has(normalized);
};

export const isGitHookEnv = (env: EnvRecord = process.env): boolean => {
  return env.WORKLOG_SOURCE?.trim() === 'git-hook';
};

const isForceColorEnv = (env: EnvRecord): boolean => {
  const normalized = normalizeEnv(env.FORCE_COLOR);
  return normalized !== undefined && FORCE_COLOR_TRUE_VALUES.has(normalized);
};

const isHardUnstyled = (opts: UiGateOptions, env: EnvRecord): boolean => {
  return opts.command === 'mcp'
    || opts.json === true
    || opts.jsonl === true
    || isGitHookEnv(env);
};

/** Extracts global styling flags before `--` without disturbing note shorthand or positional args. */
export const extractGlobalUiFlags = (
  argv: readonly string[],
): { readonly argv: readonly string[]; readonly flags: CliUiFlags } => {
  const remaining: string[] = [];
  let color = false;
  let noColor = false;
  let plain = false;
  let afterDoubleDash = false;

  for (const arg of argv) {
    if (afterDoubleDash) {
      remaining.push(arg);
      continue;
    }
    if (arg === '--') {
      afterDoubleDash = true;
      remaining.push(arg);
      continue;
    }
    if (arg === '--color') {
      color = true;
      continue;
    }
    if (arg === '--no-color') {
      noColor = true;
      continue;
    }
    if (arg === '--plain') {
      plain = true;
      continue;
    }
    remaining.push(arg);
  }

  const flags: CliUiFlags = {
    ...(color ? { color: true } : {}),
    ...(noColor ? { noColor: true } : {}),
    ...(plain ? { plain: true } : {}),
  };
  return { argv: remaining, flags };
};

/** Fail-closed ANSI color gate; hard-blocked on mcp, structured outputs, and git-hook invocations. */
export const shouldUseColor = (stream: ColorStream | undefined, opts: UiGateOptions = {}): boolean => {
  const env = opts.env ?? process.env;
  if (isHardUnstyled(opts, env)) {
    return false;
  }
  if (opts.flags?.noColor === true || opts.flags?.plain === true) {
    return false;
  }
  if (opts.flags?.color === true) {
    return true;
  }
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') {
    return false;
  }
  if (isForceColorEnv(env)) {
    return true;
  }
  if (stream?.isTTY !== true) {
    return false;
  }
  if (normalizeEnv(env.TERM) === 'dumb') {
    return false;
  }
  if (isCiEnv(env)) {
    return false;
  }
  return true;
};

const advertisesUtf8Locale = (env: EnvRecord): boolean => {
  const locale = [env.LC_ALL, env.LC_CTYPE, env.LANG].find(
    (value) => value !== undefined && value.trim() !== '',
  );
  return locale !== undefined && /utf-?8/i.test(locale);
};

/** Returns true only when UTF-8 glyphs are safe to emit on the target terminal. */
export const shouldUseUnicode = (opts: UnicodeGateOptions = {}): boolean => {
  if (opts.flags?.plain === true) {
    return false;
  }
  if (opts.isTTY !== true && opts.colorEnabled !== true) {
    return false;
  }
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  if (platform === 'win32') {
    return Boolean(env.WT_SESSION?.trim())
      || Boolean(env.TERM_PROGRAM?.trim())
      || advertisesUtf8Locale(env);
  }
  return advertisesUtf8Locale(env);
};

/** Returns true only when interactive stdin prompts (pickers, confirmations) will never hang. */
export const canPromptInteractively = (opts: InteractiveGateOptions = {}): boolean => {
  const env = opts.env ?? process.env;
  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;
  return stdin.isTTY === true
    && stdout.isTTY === true
    && !isCiEnv(env)
    && !isGitHookEnv(env)
    && opts.command !== 'mcp'
    && opts.json !== true
    && opts.jsonl !== true
    && opts.flags?.plain !== true;
};

type StyleFormat = Parameters<typeof styleText>[0];

const applyStyle = (enabled: boolean, format: StyleFormat, text: string): string => {
  if (!enabled || text === '') {
    return text;
  }
  return styleText(format, text, { validateStream: false });
};

/** Builds a theme-adaptive 16-color ANSI palette with ASCII/plain fallbacks. */
export const createTheme = (opts: CreateThemeOptions = {}): Theme => {
  const color = shouldUseColor(opts.stream, opts);
  const unicode = shouldUseUnicode({
    ...(opts.env === undefined ? {} : { env: opts.env }),
    ...(opts.flags === undefined ? {} : { flags: opts.flags }),
    ...(opts.platform === undefined ? {} : { platform: opts.platform }),
    isTTY: opts.stream?.isTTY === true,
    colorEnabled: color,
  });
  const columns = opts.columns ?? process.stdout.columns ?? DEFAULT_COLUMNS;
  const glyphs = unicode ? UNICODE_GLYPHS : ASCII_GLYPHS;

  const redacted = (text: string): string => applyStyle(color, 'yellow', text);

  return {
    color,
    unicode,
    columns,
    glyphs,
    brand: () => (color
      ? `${applyStyle(true, 'bold', 'WorkLog')}${applyStyle(true, ['cyan', 'bold'], '_')}`
      : 'WorkLog_'),
    accent: (text) => applyStyle(color, 'cyan', text),
    accentBold: (text) => applyStyle(color, ['cyan', 'bold'], text),
    bold: (text) => applyStyle(color, 'bold', text),
    dim: (text) => applyStyle(color, 'dim', text),
    blocked: (text) => applyStyle(color, ['red', 'bold'], text),
    stale: (text) => applyStyle(color, 'yellow', text),
    inProgress: (text) => applyStyle(color, 'cyan', text),
    completed: (text) => applyStyle(color, 'green', text),
    success: (text) => applyStyle(color, 'green', text),
    warning: (text) => applyStyle(color, ['yellow', 'bold'], text),
    redacted,
    highlightRedacted: (text) => (color
      ? text.replace(REDACTED_TOKEN_RE, (token) => redacted(token))
      : text),
  };
};

/** Measures printable width ignoring ANSI SGR/CSI escape codes. */
export const visibleLength = (text: string): number => {
  return Array.from(stripVTControlCharacters(text)).length;
};

/** Right-pads text to `width` printable characters regardless of embedded ANSI escapes. */
export const padEndVisible = (text: string, width: number): string => {
  const pad = Math.max(0, width - visibleLength(text));
  return pad === 0 ? text : `${text}${' '.repeat(pad)}`;
};

/** Left-pads text to `width` printable characters regardless of embedded ANSI escapes. */
export const padStartVisible = (text: string, width: number): string => {
  const pad = Math.max(0, width - visibleLength(text));
  return pad === 0 ? text : `${' '.repeat(pad)}${text}`;
};

/** Wraps plain or styled text to `maxWidth` printable characters without breaking ANSI escapes. */
export const wrapVisible = (text: string, maxWidth: number, continuationIndent = ''): string => {
  if (maxWidth <= 0 || visibleLength(text) <= maxWidth) {
    return text;
  }
  const words = text.split(/\s+/).filter((word) => word !== '');
  if (words.length <= 1) {
    return text;
  }
  const indentWidth = visibleLength(continuationIndent);
  const lines: string[] = [];
  let current = words[0] ?? '';
  let currentWidth = visibleLength(current);

  for (let i = 1; i < words.length; i += 1) {
    const word = words[i] ?? '';
    const wordWidth = visibleLength(word);
    if (currentWidth + 1 + wordWidth <= maxWidth) {
      current = `${current} ${word}`;
      currentWidth += 1 + wordWidth;
    } else {
      lines.push(current);
      current = `${continuationIndent}${word}`;
      currentWidth = indentWidth + wordWidth;
    }
  }
  lines.push(current);
  return lines.join('\n');
};

/** Renders a single crisp brand header line (no ASCII-art banners). */
export const brandHeader = (theme: Theme, subtitle?: string, version?: string): string => {
  const parts = [theme.brand()];
  if (subtitle !== undefined && subtitle !== '') {
    parts.push(theme.bold(subtitle));
  }
  if (version !== undefined && version !== '') {
    parts.push(theme.dim(`v${version}`));
  }
  return parts.join(' ');
};

/** Renders a thin muted divider line sized to the requested width. */
export const dividerLine = (theme: Theme, width = 36): string => {
  return theme.dim(theme.glyphs.divider.repeat(Math.max(1, width)));
};
