export const DEFAULT_REGISTRY_BASE_URL = 'https://registry.npmjs.org';
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const FAILURE_BACKOFF_MS = 60 * 60 * 1000;
export const CLI_NOTIFY_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MCP_NOTIFY_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const MCP_RECHECK_INTERVAL_MS = 15_000;
export const MCP_MAX_PENDING_CHECKS = 3;
export const WORKER_TIMEOUT_MS = 2_500;
export const MAX_RESPONSE_BYTES = 256 * 1024;
export const UPDATE_CACHE_FILE_NAME = 'update-check.json';

export const UPDATE_ENV = {
  cachePath: 'WORKLOG_UPDATE_CACHE_PATH',
  registryUrl: 'WORKLOG_UPDATE_REGISTRY_URL',
  forceCheck: 'WORKLOG_UPDATE_CHECK_FORCE',
  source: 'WORKLOG_SOURCE',
  noUpdateNotifier: 'NO_UPDATE_NOTIFIER',
  worklogNoUpdateNotifier: 'WORKLOG_NO_UPDATE_NOTIFIER',
  ci: 'CI',
  doNotTrack: 'DO_NOT_TRACK',
} as const;

export const MCP_ELIGIBLE_TOOLS = ['read_logs', 'start_thread', 'switch_thread', 'get_handoff'] as const;
export type McpEligibleTool = (typeof MCP_ELIGIBLE_TOOLS)[number];

export type UpdateEnvRecord = Readonly<Record<string, string | undefined>>;

export type UpdateCache = {
  lastCheckedAt: number | null;
  lastAttemptAt: number | null;
  latestVersion: string | null;
  lastNotifiedAt: number | null;
  lastNotifiedVersion: string | null;
  lastMcpNotifiedAt: number | null;
  lastMcpNotifiedVersion: string | null;
};

export type McpUpdateHint = {
  current: string;
  latest: string;
  command: string;
  note: string;
};

export type CliUpdateContext = {
  command: string;
  currentVersion: string;
  packageName: string;
  updateCheckEnabled?: boolean;
  env?: UpdateEnvRecord;
  homeDir?: string;
  isStderrTTY?: boolean;
  stderr?: Pick<NodeJS.WriteStream, 'write'>;
  now?: number;
  argv1?: string;
};

export type McpUpdateContext = {
  currentVersion: string;
  packageName: string;
  updateCheckEnabled?: boolean;
  mcpUpdateNotice?: boolean;
  env?: UpdateEnvRecord;
  homeDir?: string;
  now?: () => number;
  argv1?: string;
};

export type WorkerPayload = {
  packageName: string;
  registryBaseUrl: string;
  cachePath: string;
  timeoutMs: number;
};

export type McpUpdateNotifier = {
  triggerBackgroundRefresh(): void;
  consumeHintForTool(toolName: string, isError?: boolean): McpUpdateHint | null;
};

export type PackageMetadata = {
  readonly name: string;
  readonly version: string;
};
