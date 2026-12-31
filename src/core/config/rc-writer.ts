import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateSyncToken, validateSyncUrl } from './load-config.js';
import { resolveRcLabel, resolveRcPath, type RcEnvRecord } from './rc-path.js';
import { ConfigError } from './schema.js';

export { resolveRcLabel, resolveRcPath, type RcEnvRecord };

const PRIVATE_RC_MODE = 0o600;
const RENAME_RETRY_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY']);
const RENAME_MAX_ATTEMPTS = 5;
const RENAME_RETRY_DELAY_MS = 15;
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

export type UpdateRcOptions = {
  readonly env: RcEnvRecord;
  readonly homeDir: string;
  readonly cwd: string;
};

export type RcConfigPatch = {
  readonly telemetryEnabled?: boolean;
  readonly syncUrl?: string;
  readonly syncToken?: string;
  readonly autoSync?: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const sleepSync = (ms: number): void => {
  Atomics.wait(SLEEP_CELL, 0, 0, ms);
};

const isTransientLockError = (error: unknown): boolean => {
  return process.platform === 'win32'
    && error instanceof Error
    && 'code' in error
    && typeof error.code === 'string'
    && RENAME_RETRY_CODES.has(error.code);
};

const renameWithRetry = (from: string, to: string): void => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= RENAME_MAX_ATTEMPTS || !isTransientLockError(error)) {
        throw error;
      }
      sleepSync(RENAME_RETRY_DELAY_MS * attempt);
    }
  }
};

const validatePatch = (patch: RcConfigPatch, rcLabel: string): RcConfigPatch => {
  return {
    ...(patch.telemetryEnabled === undefined ? {} : { telemetryEnabled: patch.telemetryEnabled }),
    ...(patch.syncUrl === undefined ? {} : { syncUrl: validateSyncUrl(patch.syncUrl, rcLabel) }),
    ...(patch.syncToken === undefined ? {} : { syncToken: validateSyncToken(patch.syncToken, rcLabel) }),
    ...(patch.autoSync === undefined ? {} : { autoSync: patch.autoSync }),
  };
};

/** Atomically merges validated fields into ~/.worklogrc (or WORKLOG_CONFIG) with 0600 permissions. */
export const updateRcConfig = (patch: RcConfigPatch, options: UpdateRcOptions): string => {
  const rcPath = resolveRcPath(options.env, options.homeDir, options.cwd);
  const rcLabel = resolveRcLabel(options.env);
  const validatedPatch = validatePatch(patch, rcLabel);
  let existing: Record<string, unknown> = {};
  let existingMode: number | undefined;

  try {
    const stat = fs.lstatSync(rcPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new ConfigError(`${rcLabel} must be a regular file.`, rcLabel);
    }
    existingMode = stat.mode & 0o777;
    const raw = fs.readFileSync(rcPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      throw new ConfigError(`${rcLabel} must contain a JSON object.`, rcLabel);
    }
    existing = parsed;
  } catch (cause) {
    if (cause instanceof ConfigError) {
      throw cause;
    }
    const code = isRecord(cause) ? cause.code : undefined;
    if (code !== 'ENOENT') {
      throw new ConfigError(`${rcLabel} could not be read or parsed as JSON.`, rcLabel, undefined, { cause });
    }
  }

  const updated = { ...existing, ...validatedPatch };
  const dir = path.dirname(rcPath);
  const mode = existingMode === undefined ? PRIVATE_RC_MODE : existingMode & PRIVATE_RC_MODE;
  const tempPath = `${rcPath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tempPath, `${JSON.stringify(updated, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode,
    });
    if (process.platform !== 'win32') {
      fs.chmodSync(tempPath, mode);
    }
    renameWithRetry(tempPath, rcPath);
  } catch (cause) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup errors after a failed atomic write.
    }
    throw new ConfigError(`${rcLabel} could not be written.`, rcLabel, undefined, { cause });
  }
  return rcPath;
};
