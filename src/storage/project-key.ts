import { ValidationError } from './errors.js';

export const PROJECT_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_KEY_LENGTH = 64;
const URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP_REMOTE_PATTERN = /^[^\s@/\\]+@[^\s:/\\]+:/;

export const isProjectKey = (value: unknown): value is string => {
  return typeof value === 'string' && PROJECT_KEY_PATTERN.test(value);
};

const lastSegment = (value: string): string => {
  return value.split(/[\\/]+/).filter((segment) => segment.length > 0).at(-1) ?? '';
};

/** Maps a project name, path, or Git remote URL to its canonical key; pure and deterministic. */
export const normalizeProjectKey = (raw: string): string => {
  if (typeof raw !== 'string') {
    throw new ValidationError('Project name must be a string.');
  }

  let value = raw.normalize('NFKC').trim();
  if (URL_PATTERN.test(value)) {
    value = lastSegment(value.split(/[?#]/, 1)[0] ?? '');
  } else if (SCP_REMOTE_PATTERN.test(value)) {
    value = lastSegment(value.slice(value.indexOf(':') + 1));
  } else if (/[\\/]/.test(value)) {
    value = lastSegment(value);
  }

  const key = value
    .replace(/\.git$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_KEY_LENGTH)
    .replace(/-+$/, '');

  if (!PROJECT_KEY_PATTERN.test(key)) {
    throw new ValidationError('Project name must contain at least one ASCII letter or digit.');
  }
  return key;
};
