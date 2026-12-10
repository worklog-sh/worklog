import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, ENV, RC_FILE_NAME } from '../config/schema.js';
import { resolveRcPath, type EnvRecord } from './opt-out.js';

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

  try {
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
  const tempPath = `${rcPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tempPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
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
