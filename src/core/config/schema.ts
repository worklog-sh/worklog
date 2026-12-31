import { COMPLETED_THREAD_RETENTION_DAYS } from '../archive.js';

export type WorkLogConfig = {
  /** Absolute database path, or ":memory:". */
  readonly dbPath: string;
  /** Raw project name; normalized when used. */
  readonly defaultProject?: string;
  readonly archiveAfterDays: number;
  readonly telemetryEnabled: boolean;
  readonly updateCheckEnabled?: boolean;
  readonly mcpUpdateNotice?: boolean;
  readonly starPromptEnabled?: boolean;
  readonly syncUrl?: string;
  readonly syncToken?: string;
  readonly syncTokenFromRc?: boolean;
  readonly autoSync?: boolean;
  /** Redaction cannot be turned off in Phase 1 (AGENTS.md rule 5). */
  readonly redact: true;
};

/** Values set by CLI flags; they win over every other layer. */
export type ConfigOverrides = {
  readonly dbPath?: string;
};

export type LoadConfigOptions = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  /** Resolves relative CLI flag paths and WORKLOG_CONFIG. */
  readonly cwd: string;
  readonly overrides?: ConfigOverrides;
};

/** Bad config file or env value; messages never contain values or file paths. */
export class ConfigError extends Error {
  readonly source: string;
  readonly key: string | undefined;

  constructor(message: string, source: string, key?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ConfigError';
    this.source = source;
    this.key = key;
  }
}

export const RC_FILE_NAME = '.worklogrc';
export const MIN_ARCHIVE_AFTER_DAYS = 1;
export const MAX_ARCHIVE_AFTER_DAYS = 3650;
export const DEFAULT_ARCHIVE_AFTER_DAYS = COMPLETED_THREAD_RETENTION_DAYS;

export const ENV = {
  config: 'WORKLOG_CONFIG',
  dbPath: 'WORKLOG_DB_PATH',
  defaultProject: 'WORKLOG_DEFAULT_PROJECT',
  archiveAfterDays: 'WORKLOG_ARCHIVE_AFTER_DAYS',
  telemetry: 'WORKLOG_TELEMETRY',
  noTelemetry: 'WORKLOG_NO_TELEMETRY',
  doNotTrack: 'DO_NOT_TRACK',
  syncUrl: 'WORKLOG_SYNC_URL',
  syncToken: 'WORKLOG_SYNC_TOKEN',
  autoSync: 'WORKLOG_AUTO_SYNC',
} as const;

export const RC_KEYS = [
  'dbPath',
  'defaultProject',
  'archiveAfterDays',
  'telemetryEnabled',
  'updateCheckEnabled',
  'mcpUpdateNotice',
  'starPromptEnabled',
  'syncUrl',
  'syncToken',
  'autoSync',
  'redact',
] as const;
