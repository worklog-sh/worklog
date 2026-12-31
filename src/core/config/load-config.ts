import fs from 'node:fs';
import path from 'node:path';
import { ValidationError, normalizeProjectKey } from '../../storage/contracts.js';
import { closestMatch } from '../edit-distance.js';
import {
  ConfigError,
  DEFAULT_ARCHIVE_AFTER_DAYS,
  ENV,
  MAX_ARCHIVE_AFTER_DAYS,
  MIN_ARCHIVE_AFTER_DAYS,
  RC_FILE_NAME,
  RC_KEYS,
  type LoadConfigOptions,
  type WorkLogConfig,
} from './schema.js';

type Layer = {
  dbPath?: string;
  defaultProject?: string;
  archiveAfterDays?: number;
  telemetryEnabled?: boolean;
  updateCheckEnabled?: boolean;
  mcpUpdateNotice?: boolean;
  starPromptEnabled?: boolean;
  syncUrl?: string;
  syncToken?: string;
  autoSync?: boolean;
};

const MEMORY_DB_PATH = ':memory:';
const TRUE_VALUES = ['1', 'true'];
const FALSE_VALUES = ['0', 'false'];
const DEFAULT_RC_LABEL = `~/${RC_FILE_NAME}`;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const expandHome = (value: string, homeDir: string): string => {
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(1));
  }
  return value;
};

/** Config-file and env paths must not depend on the cwd, so they must be absolute or "~"-prefixed. */
const configuredDbPath = (value: string, homeDir: string, source: string): string => {
  if (value === MEMORY_DB_PATH) {
    return value;
  }
  const expanded = expandHome(value, homeDir);
  if (value.includes('\0') || !path.isAbsolute(expanded)) {
    throw new ConfigError(`${source}: "dbPath" must be an absolute path or start with "~/".`, source, 'dbPath');
  }
  return path.resolve(expanded);
};

const checkProject = (value: string, source: string): string => {
  const trimmed = value.trim();
  try {
    normalizeProjectKey(trimmed);
  } catch (cause) {
    if (cause instanceof ValidationError) {
      throw new ConfigError(
        `${source}: "defaultProject" must contain at least one ASCII letter or digit.`,
        source,
        'defaultProject',
        { cause },
      );
    }
    throw cause;
  }
  return trimmed;
};

const checkArchiveDays = (value: unknown, source: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value)
    || value < MIN_ARCHIVE_AFTER_DAYS || value > MAX_ARCHIVE_AFTER_DAYS) {
    throw new ConfigError(
      `${source}: "archiveAfterDays" must be an integer from ${MIN_ARCHIVE_AFTER_DAYS} to ${MAX_ARCHIVE_AFTER_DAYS}.`,
      source,
      'archiveAfterDays',
    );
  }
  return value;
};

const checkSyncUrl = (value: unknown, source: string): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`${source}: "syncUrl" must be a non-empty http(s) URL.`, source, 'syncUrl');
  }
  const raw = value.trim();
  if (/[\u0000-\u001F\u007F\s]/.test(raw)) {
    throw new ConfigError(`${source}: "syncUrl" must not contain whitespace or control characters.`, source, 'syncUrl');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch (cause) {
    throw new ConfigError(`${source}: "syncUrl" must be a valid http(s) URL.`, source, 'syncUrl', { cause });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ConfigError(`${source}: "syncUrl" must use http or https.`, source, 'syncUrl');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ConfigError(`${source}: "syncUrl" must not include embedded credentials.`, source, 'syncUrl');
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new ConfigError(`${source}: "syncUrl" must not include query parameters or fragments.`, source, 'syncUrl');
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
};

const checkSyncToken = (value: unknown, source: string): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`${source}: "syncToken" must be a non-empty string.`, source, 'syncToken');
  }
  const trimmed = value.trim();
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    throw new ConfigError(`${source}: "syncToken" must not contain whitespace or control characters.`, source, 'syncToken');
  }
  return trimmed;
};

const jsonErrorLocation = (error: unknown, text: string): string => {
  const message = error instanceof Error ? error.message : '';
  const lineColumn = /line (\d+) column (\d+)/.exec(message);
  if (lineColumn !== null) {
    return ` (line ${lineColumn[1]}, column ${lineColumn[2]})`;
  }
  const position = /position (\d+)/.exec(message);
  if (position === null) {
    return '';
  }
  const before = text.slice(0, Number(position[1]));
  const lines = before.split('\n');
  return ` (line ${lines.length}, column ${(lines.at(-1)?.length ?? 0) + 1})`;
};

const readRcFile = (filePath: string, label: string, required: boolean): unknown => {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (cause) {
    const code = isRecord(cause) ? cause.code : undefined;
    if (code === 'ENOENT' && !required) {
      return {};
    }
    const reason = code === 'ENOENT' ? 'was not found' : 'could not be read';
    throw new ConfigError(`${label} ${reason}.`, label, undefined, { cause });
  }

  const content = text.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(content);
  } catch (cause) {
    // The parser message can quote file content, so only the location is reported.
    throw new ConfigError(`${label} is not valid JSON${jsonErrorLocation(cause, content)}.`, label);
  }
};

const parseRc = (raw: unknown, label: string, homeDir: string): Layer => {
  if (!isRecord(raw)) {
    throw new ConfigError(`${label} must contain a JSON object.`, label);
  }

  const layer: Layer = {};
  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case '$schema':
        break;
      case 'dbPath':
        if (typeof value !== 'string' || value.trim() === '') {
          throw new ConfigError(`${label}: "dbPath" must be a non-empty string.`, label, key);
        }
        layer.dbPath = configuredDbPath(value.trim(), homeDir, label);
        break;
      case 'defaultProject':
        if (typeof value !== 'string' || value.trim() === '') {
          throw new ConfigError(`${label}: "defaultProject" must be a non-empty string.`, label, key);
        }
        layer.defaultProject = checkProject(value, label);
        break;
      case 'archiveAfterDays':
        layer.archiveAfterDays = checkArchiveDays(value, label);
        break;
      case 'telemetryEnabled':
        if (typeof value !== 'boolean') {
          throw new ConfigError(`${label}: "telemetryEnabled" must be true or false.`, label, key);
        }
        layer.telemetryEnabled = value;
        break;
      case 'updateCheckEnabled':
        if (typeof value !== 'boolean') {
          throw new ConfigError(`${label}: "updateCheckEnabled" must be true or false.`, label, key);
        }
        layer.updateCheckEnabled = value;
        break;
      case 'mcpUpdateNotice':
        if (typeof value !== 'boolean') {
          throw new ConfigError(`${label}: "mcpUpdateNotice" must be true or false.`, label, key);
        }
        layer.mcpUpdateNotice = value;
        break;
      case 'starPromptEnabled':
        if (typeof value !== 'boolean') {
          throw new ConfigError(`${label}: "starPromptEnabled" must be true or false.`, label, key);
        }
        layer.starPromptEnabled = value;
        break;
      case 'syncUrl':
        layer.syncUrl = checkSyncUrl(value, label);
        break;
      case 'syncToken':
        layer.syncToken = checkSyncToken(value, label);
        break;
      case 'autoSync':
        if (typeof value !== 'boolean') {
          throw new ConfigError(`${label}: "autoSync" must be true or false.`, label, key);
        }
        layer.autoSync = value;
        break;
      case 'redact':
        if (value === false) {
          throw new ConfigError(`${label}: "redact" cannot be false; redaction is always on.`, label, key);
        }
        if (value !== true) {
          throw new ConfigError(`${label}: "redact" must be true.`, label, key);
        }
        break;
      default: {
        const suggestion = closestMatch(key, RC_KEYS, () => 2);
        const hint = suggestion === undefined ? '' : ` Did you mean "${suggestion}"?`;
        throw new ConfigError(`${label}: unknown key "${key}".${hint}`, label, key);
      }
    }
  }
  return layer;
};

const envValue = (env: LoadConfigOptions['env'], name: string): string | undefined => {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
};

const isTruthyFlag = (value: string | undefined): boolean => {
  return value !== undefined && TRUE_VALUES.includes(value.toLowerCase());
};

const parseEnv = (env: LoadConfigOptions['env'], homeDir: string): Layer => {
  const layer: Layer = {};

  const dbPath = envValue(env, ENV.dbPath);
  if (dbPath !== undefined) {
    layer.dbPath = configuredDbPath(dbPath, homeDir, ENV.dbPath);
  }

  const defaultProject = envValue(env, ENV.defaultProject);
  if (defaultProject !== undefined) {
    layer.defaultProject = checkProject(defaultProject, ENV.defaultProject);
  }

  const archiveAfterDays = envValue(env, ENV.archiveAfterDays);
  if (archiveAfterDays !== undefined) {
    const parsed = /^\d+$/.test(archiveAfterDays) ? Number(archiveAfterDays) : Number.NaN;
    layer.archiveAfterDays = checkArchiveDays(parsed, ENV.archiveAfterDays);
  }

  const telemetry = envValue(env, ENV.telemetry)?.toLowerCase();
  if (telemetry !== undefined) {
    if (TRUE_VALUES.includes(telemetry)) {
      layer.telemetryEnabled = true;
    } else if (FALSE_VALUES.includes(telemetry)) {
      layer.telemetryEnabled = false;
    } else {
      throw new ConfigError(`${ENV.telemetry} must be 1, 0, true, or false.`, ENV.telemetry, 'telemetryEnabled');
    }
  }

  const syncUrl = envValue(env, ENV.syncUrl);
  if (syncUrl !== undefined) {
    layer.syncUrl = checkSyncUrl(syncUrl, ENV.syncUrl);
  }

  const syncToken = envValue(env, ENV.syncToken);
  if (syncToken !== undefined) {
    layer.syncToken = checkSyncToken(syncToken, ENV.syncToken);
  }

  const autoSync = envValue(env, ENV.autoSync)?.toLowerCase();
  if (autoSync !== undefined) {
    if (TRUE_VALUES.includes(autoSync)) {
      layer.autoSync = true;
    } else if (FALSE_VALUES.includes(autoSync)) {
      layer.autoSync = false;
    } else {
      throw new ConfigError(`${ENV.autoSync} must be 1, 0, true, or false.`, ENV.autoSync, 'autoSync');
    }
  }
  return layer;
};

const parseOverrides = (options: LoadConfigOptions): Layer => {
  const layer: Layer = {};
  const { overrides } = options;
  if (overrides?.dbPath !== undefined) {
    const value = overrides.dbPath.trim();
    if (value === '' || value.includes('\0')) {
      throw new ConfigError('--db must be a non-empty path.', '--db', 'dbPath');
    }
    layer.dbPath = value === MEMORY_DB_PATH
      ? value
      : path.resolve(options.cwd, expandHome(value, options.homeDir));
  }
  return layer;
};

/** Merges flags > env > ~/.worklogrc > defaults; see src/core/config/README.md. */
export const loadConfig = (options: LoadConfigOptions): WorkLogConfig => {
  const customPath = envValue(options.env, ENV.config);
  const rcPath = customPath === undefined
    ? path.join(options.homeDir, RC_FILE_NAME)
    : path.resolve(options.cwd, expandHome(customPath, options.homeDir));
  const rcLabel = customPath === undefined ? DEFAULT_RC_LABEL : `${ENV.config} file`;

  const rc = parseRc(readRcFile(rcPath, rcLabel, customPath !== undefined), rcLabel, options.homeDir);
  const env = parseEnv(options.env, options.homeDir);
  const flags = parseOverrides(options);
  const merged: Layer = { ...rc, ...env, ...flags };

  const optedOut = isTruthyFlag(envValue(options.env, ENV.doNotTrack))
    || isTruthyFlag(envValue(options.env, ENV.noTelemetry));

  const syncTokenFromRc = env.syncToken === undefined && rc.syncToken !== undefined;

  return {
    dbPath: merged.dbPath ?? path.join(options.homeDir, '.worklog', 'log.db'),
    ...(merged.defaultProject === undefined ? {} : { defaultProject: merged.defaultProject }),
    archiveAfterDays: merged.archiveAfterDays ?? DEFAULT_ARCHIVE_AFTER_DAYS,
    telemetryEnabled: optedOut ? false : (merged.telemetryEnabled ?? true),
    updateCheckEnabled: merged.updateCheckEnabled ?? true,
    mcpUpdateNotice: merged.mcpUpdateNotice ?? true,
    starPromptEnabled: merged.starPromptEnabled ?? true,
    ...(merged.syncUrl === undefined ? {} : { syncUrl: merged.syncUrl }),
    ...(merged.syncToken === undefined ? {} : { syncToken: merged.syncToken }),
    ...(syncTokenFromRc ? { syncTokenFromRc: true } : {}),
    ...(merged.autoSync === undefined ? {} : { autoSync: merged.autoSync }),
    redact: true,
  };
};
