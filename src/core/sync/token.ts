import { randomBytes } from 'node:crypto';

export const SYNC_TOKEN_PREFIX = 'wl_sync_';

/** Generates a cryptographically random WorkLog sync bearer token. */
export const generateSyncToken = (): string => {
  return `${SYNC_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
};
