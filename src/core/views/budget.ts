/** Handoff output never exceeds this many code points (about 500 tokens). */
export const HANDOFF_MAX_CHARS = 2000;

const ELLIPSIS = '…';
// Strips ANSI OSC/CSI/ESC escapes, non-whitespace C0/C1 controls, Bidi overrides, zero-width, and Unicode tags.
const UNSAFE_DISPLAY_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]|\p{Default_Ignorable_Code_Point}/gu;

/** Strips terminal escape sequences, control characters, Bidi overrides, and invisible Unicode tag chars. */
export const stripUnsafeChars = (text: string): string => text.replace(UNSAFE_DISPLAY_RE, '');

export const codePointLength = (text: string): number => [...text].length;

/** Deterministic token estimate: one token per four code points, rounded up. */
export const estimateTokens = (text: string): number => Math.ceil(codePointLength(text) / 4);

/** Strips unsafe control/escape characters, collapses whitespace to single spaces, and trims. */
export const singleLine = (text: string): string => stripUnsafeChars(text).replace(/\s+/g, ' ').trim();

/** Single-line text of at most `max` code points, ending in `…` when shortened. */
export const clip = (text: string, max: number): string => {
  const line = singleLine(text);
  const points = [...line];
  if (points.length <= max) {
    return line;
  }
  if (max <= 0) {
    return '';
  }
  return `${points.slice(0, max - 1).join('').trimEnd()}${ELLIPSIS}`;
};
