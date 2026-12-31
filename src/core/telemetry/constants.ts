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
  'sync',
  'telemetry',
  'feedback',
  'cloud',
  'star_prompt',
  'mcp_tool',
] as const;

/** Coarse agent buckets; raw MCP client names are never sent. */
export const TELEMETRY_AGENTS = [
  'claude-code',
  'claude-desktop',
  'cursor',
  'vscode',
  'copilot-cli',
  'gemini-cli',
  'codex',
  'windsurf',
  'antigravity',
  'other',
] as const;

export const TELEMETRY_MCP_TOOLS = [
  'log_checkpoint',
  'start_thread',
  'switch_thread',
  'read_logs',
  'get_handoff',
] as const;

/** Fields present on every event. */
export const TELEMETRY_BASE_FIELDS = [
  'event',
  'command',
  'cliVersion',
  'os',
  'arch',
  'nodeVersion',
] as const;

/** Optional enum-only fields: `agent` (mcp, mcp_tool), `tool` (mcp_tool), `agents` (init). */
export const TELEMETRY_OPTIONAL_FIELDS = ['agent', 'tool', 'agents'] as const;

export const TELEMETRY_FIELDS = [...TELEMETRY_BASE_FIELDS, ...TELEMETRY_OPTIONAL_FIELDS] as const;

/** Default public telemetry collector URL; override via WORKLOG_TELEMETRY_ENDPOINT. */
export const DEFAULT_TELEMETRY_ENDPOINT = 'https://worklog-telemetry-worker.amosi.workers.dev/events';
export const TELEMETRY_ENDPOINT_ENV = 'WORKLOG_TELEMETRY_ENDPOINT';
export const TELEMETRY_TIMEOUT_MS = 400;
/** Versioned so users see the notice again whenever the collected fields change. */
export const TELEMETRY_NOTICE_FILE = '.telemetry-notice-shown-v2';
export const TELEMETRY_NOTICE_LINE =
  'WorkLog collects anonymous command counts (command, version, os, arch, node, agent type, MCP tool). Opt out: worklog telemetry off or DO_NOT_TRACK=1.';
