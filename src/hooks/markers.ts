import {
  HOOK_END_MARKER,
  HOOK_START_MARKER,
  HookInstallerError,
} from './types.js';

const POSIX_SHEBANG = '#!/bin/sh';
const SHEBANG_ONLY_RE = /^#!\s*\/(?:usr\/bin\/env\s+)?(?:bin\/)?sh\s*$/;

const normalizeLf = (text: string): string => text.replace(/\r\n/g, '\n');

const findMarkerRange = (
  lines: readonly string[],
  hookLabel: string,
): { readonly start: number; readonly end: number } | undefined => {
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trimEnd();
    if (trimmed === HOOK_START_MARKER) {
      starts.push(i);
    } else if (trimmed === HOOK_END_MARKER) {
      ends.push(i);
    }
  }

  if (starts.length === 0 && ends.length === 0) {
    return undefined;
  }
  if (starts.length !== 1 || ends.length !== 1) {
    throw new HookInstallerError(
      'MALFORMED_MARKERS',
      `Hook "${hookLabel}" has unbalanced or duplicate WorkLog markers; resolve manually.`,
    );
  }
  const start = starts[0];
  const end = ends[0];
  if (start === undefined || end === undefined || start >= end) {
    throw new HookInstallerError(
      'MALFORMED_MARKERS',
      `Hook "${hookLabel}" has inverted WorkLog markers; resolve manually.`,
    );
  }
  return { start, end };
};

/** Removes a leading `#!` shebang line and surrounding blank lines from a hook template. */
export const stripShebang = (script: string): string => {
  const lines = normalizeLf(script).split('\n');
  if ((lines[0] ?? '').startsWith('#!')) {
    lines.shift();
  }
  return lines.join('\n').trim();
};

/** Wraps a hook snippet in WorkLog's explicit start/end markers. */
export const formatMarkerBlock = (snippet: string): string => {
  const body = stripShebang(snippet);
  return `${HOOK_START_MARKER}\n${body}\n${HOOK_END_MARKER}`;
};

export type UpsertMarkerResult = {
  readonly content: string;
  readonly action: 'created' | 'appended' | 'updated' | 'unchanged';
};

/** Inserts or updates WorkLog's delimited block without clobbering surrounding hook code. */
export const upsertMarkerBlock = (
  existing: string | undefined,
  snippet: string,
  hookLabel: string,
): UpsertMarkerResult => {
  const block = formatMarkerBlock(snippet);

  if (existing === undefined) {
    return { content: `${POSIX_SHEBANG}\n\n${block}\n`, action: 'created' };
  }

  const normalized = normalizeLf(existing);
  const lines = normalized.split('\n');
  const range = findMarkerRange(lines, hookLabel);

  if (range === undefined) {
    const trimmed = normalized.trimEnd();
    const content = trimmed === ''
      ? `${POSIX_SHEBANG}\n\n${block}\n`
      : `${trimmed}\n\n${block}\n`;
    return { content, action: 'appended' };
  }

  const updatedLines = [
    ...lines.slice(0, range.start),
    ...block.split('\n'),
    ...lines.slice(range.end + 1),
  ];
  const content = `${updatedLines.join('\n').trimEnd()}\n`;
  if (content === `${normalized.trimEnd()}\n` && normalized.endsWith('\n')) {
    return { content: normalized, action: 'unchanged' };
  }
  return { content, action: 'updated' };
};

export type RemoveMarkerResult = {
  readonly content: string | undefined;
  readonly action: 'removed' | 'deleted' | 'skipped';
};

/** Removes only WorkLog's delimited block; signals deletion when nothing meaningful remains. */
export const removeMarkerBlock = (existing: string, hookLabel: string): RemoveMarkerResult => {
  const normalized = normalizeLf(existing);
  const lines = normalized.split('\n');
  const range = findMarkerRange(lines, hookLabel);

  if (range === undefined) {
    return { content: existing, action: 'skipped' };
  }

  const before = lines.slice(0, range.start);
  const after = lines.slice(range.end + 1);
  while (before.length > 0 && (before[before.length - 1] ?? '').trim() === '') {
    before.pop();
  }
  while (after.length > 0 && (after[0] ?? '').trim() === '') {
    after.shift();
  }

  const remaining = before.length > 0 && after.length > 0
    ? [...before, '', ...after]
    : [...before, ...after];
  const nonEmpty = remaining.filter((line) => line.trim() !== '');

  if (nonEmpty.length === 0 || (nonEmpty.length === 1 && SHEBANG_ONLY_RE.test(nonEmpty[0] ?? ''))) {
    return { content: undefined, action: 'deleted' };
  }
  return { content: `${remaining.join('\n').trimEnd()}\n`, action: 'removed' };
};
