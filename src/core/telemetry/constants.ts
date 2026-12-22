export const TELEMETRY_COMMANDS = [
  'init',
  'add',
  'start',
  'use',
  'done',
  'read',
  'status',
  'daily',
  'handoff',
  'recap',
  'mcp',
  'telemetry',
  'feedback',
  'cloud',
  'star_prompt',
] as const;

export const TELEMETRY_FIELDS = [
  'event',
  'command',
  'cliVersion',
  'os',
  'arch',
  'nodeVersion',
] as const;

/** Default public telemetry collector URL; override via WORKLOG_TELEMETRY_ENDPOINT. */
export const DEFAULT_TELEMETRY_ENDPOINT = 'https://worklog-telemetry-worker.amosi.workers.dev/events';
export const TELEMETRY_ENDPOINT_ENV = 'WORKLOG_TELEMETRY_ENDPOINT';
export const TELEMETRY_TIMEOUT_MS = 400;
export const TELEMETRY_NOTICE_FILE = '.telemetry-notice-shown';
export const TELEMETRY_NOTICE_LINE =
  'WorkLog collects anonymous command counts (command, version, os, arch, node). Opt out: worklog telemetry off or DO_NOT_TRACK=1.';
