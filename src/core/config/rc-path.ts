import path from 'node:path';
import { ENV, RC_FILE_NAME } from './schema.js';

export type RcEnvRecord = Readonly<Record<string, string | undefined>>;

/** Expands a leading "~" path segment using homeDir. */
export const expandHome = (value: string, homeDir: string): string => {
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(1));
  }
  return value;
};

/** Safe user-facing label for the active config file; never contains full paths. */
export const resolveRcLabel = (env: RcEnvRecord): string => {
  return (env[ENV.config]?.trim() ?? '') !== '' ? `${ENV.config} file` : `~/${RC_FILE_NAME}`;
};

/** Resolves the active ~/.worklogrc path, honoring WORKLOG_CONFIG when set. */
export const resolveRcPath = (env: RcEnvRecord, homeDir: string, cwd: string): string => {
  const custom = env[ENV.config]?.trim();
  return custom === undefined || custom === ''
    ? path.join(homeDir, RC_FILE_NAME)
    : path.resolve(cwd, expandHome(custom, homeDir));
};
