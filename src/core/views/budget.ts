/** Handoff output never exceeds this many code points (about 500 tokens). */
export const HANDOFF_MAX_CHARS = 2000;

const ELLIPSIS = '…';

export const codePointLength = (text: string): number => [...text].length;

/** Deterministic token estimate: one token per four code points, rounded up. */
export const estimateTokens = (text: string): number => Math.ceil(codePointLength(text) / 4);

/** Collapses whitespace to single spaces and trims. */
export const singleLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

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
