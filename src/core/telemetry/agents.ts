import { TELEMETRY_AGENTS } from './constants.js';

export type TelemetryAgent = (typeof TELEMETRY_AGENTS)[number];

/** Ordered substring rules; first match wins (e.g. `claude-code` before generic `claude`). */
const AGENT_RULES: ReadonlyArray<readonly [readonly string[], TelemetryAgent]> = [
  [['claude-code', 'claude code'], 'claude-code'],
  [['claude'], 'claude-desktop'],
  [['cursor'], 'cursor'],
  [['windsurf', 'codeium'], 'windsurf'],
  [['antigravity'], 'antigravity'],
  [['copilot'], 'copilot-cli'],
  [['visual studio code', 'vscode', 'vs code'], 'vscode'],
  [['gemini'], 'gemini-cli'],
  [['codex'], 'codex'],
];

const AGENT_SET: ReadonlySet<string> = new Set(TELEMETRY_AGENTS);

export const isTelemetryAgent = (value: unknown): value is TelemetryAgent => {
  return typeof value === 'string' && AGENT_SET.has(value);
};

/** Maps a raw MCP `clientInfo.name` to a coarse allowlisted bucket; unknown names become `other`. */
export const normalizeAgentName = (clientName: unknown): TelemetryAgent => {
  if (typeof clientName !== 'string') {
    return 'other';
  }
  const name = clientName.toLowerCase();
  for (const [needles, agent] of AGENT_RULES) {
    if (needles.some((needle) => name.includes(needle))) {
      return agent;
    }
  }
  return 'other';
};
