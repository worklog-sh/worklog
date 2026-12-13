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

/** The project part of a name, path, or remote: its last segment, never credentials or parent folders. */
const projectSegment = (raw: string): string => {
  const value = raw.normalize('NFKC').trim();
  if (URL_PATTERN.test(value)) {
    return lastSegment(value.split(/[?#]/, 1)[0] ?? '');
  }
  if (SCP_REMOTE_PATTERN.test(value)) {
    return lastSegment(value.slice(value.indexOf(':') + 1));
  }
  return /[\\/]/.test(value) ? lastSegment(value) : value;
};

/** Removes `user:password@`, query/fragment tokens, and SCP passwords from remotes before storage. */
export const stripUrlCredentials = (url: string): string => {
  const trimmed = url.trim();
  if (URL_PATTERN.test(trimmed)) {
    const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? '';
    return withoutQuery.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, '$1');
  }
  if (SCP_REMOTE_PATTERN.test(trimmed)) {
    return trimmed.replace(/^[^\s@/\\:]+:[^\s@/\\]+@/, '');
  }
  return trimmed;
};

/** Human-readable project name safe to store: paths and remotes reduce to their last segment. */
export const projectDisplayName = (raw: string, fallback: string): string => {
  const name = projectSegment(raw).replace(/\.git$/i, '').trim();
  return name === '' ? fallback : name;
};

/** Maps a project name, path, or Git remote URL to its canonical key; pure and deterministic. */
export const normalizeProjectKey = (raw: string): string => {
  if (typeof raw !== 'string') {
    throw new ValidationError('Project name must be a string.');
  }

  const key = projectSegment(raw)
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
