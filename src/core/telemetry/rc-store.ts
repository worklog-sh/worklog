import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, ENV, RC_FILE_NAME } from '../config/schema.js';
import { resolveRcPath, type EnvRecord } from './opt-out.js';

const PRIVATE_RC_MODE = 0o600;

export type UpdateRcOptions = {
  readonly env: EnvRecord;
  readonly homeDir: string;
  readonly cwd: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

/** Updates only `telemetryEnabled` in ~/.worklogrc (or WORKLOG_CONFIG) without clobbering other keys. */
export const updateTelemetryPreference = (enabled: boolean, options: UpdateRcOptions): string => {
  const rcPath = resolveRcPath(options.env, options.homeDir, options.cwd);
  const rcLabel = options.env[ENV.config]?.trim() ? `${ENV.config} file` : `~/${RC_FILE_NAME}`;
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

  const updated = { ...existing, telemetryEnabled: enabled };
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
    fs.renameSync(tempPath, rcPath);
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
