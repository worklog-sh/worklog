import type { DetectedEnvironment } from './types.js';
import { buildCopilotCliMcpEntry, buildMcpServerEntry, buildVsCodeMcpEntry } from './wirers/mcp.js';

/** Builds a deterministic, privacy-safe Markdown setup prompt for any coding agent. */
export const buildAgentSetupPrompt = (
  detected: DetectedEnvironment,
  skillBody: string,
): string => {
  const mcpEntry = buildMcpServerEntry(detected.worklogOnPath);
  const mcpJson = JSON.stringify({ mcpServers: { worklog: mcpEntry } }, null, 2);
  const vsCodeMcpJson = JSON.stringify({ servers: { worklog: buildVsCodeMcpEntry(detected.worklogOnPath) } }, null, 2);
  const copilotCliMcpJson = JSON.stringify({ mcpServers: { worklog: buildCopilotCliMcpEntry(detected.worklogOnPath) } }, null, 2);

  return [
    '# Set Up WorkLog for This Agent',
    '',
    'Please configure **WorkLog** (local-first context memory CLI + MCP server) for this workspace and your agent environment without overwriting any existing user configuration.',
    '',
    '## 1. Register the WorkLog MCP Server (if supported)',
    '',
    'Merge the following `"worklog"` entry into your MCP configuration file (preserving all existing servers):',
    '',
    '```json',
    mcpJson,
    '```',
    '',
    'For VS Code Copilot (`User/mcp.json` or `.vscode/mcp.json`), merge under `"servers"` instead:',
    '',
    '```json',
    vsCodeMcpJson,
    '```',
    '',
    'For GitHub Copilot CLI (`~/.copilot/mcp-config.json`), include `type` and `tools`:',
    '',
    '```json',
    copilotCliMcpJson,
    '```',
    '',
    '## 2. Add the WorkLog Agent Playbook to Your Rules File',
    '',
    'Place the following instructions into your agent\'s rules/instructions file (for example: `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, `~/.copilot/skills/worklog/SKILL.md`, `~/.gemini/config/skills/worklog/SKILL.md`, `.windsurfrules`, `.clinerules`, or your editor\'s custom instructions):',
    '',
    '```markdown',
    skillBody.trim(),
    '```',
    '',
    '## 3. Verify Setup',
    '',
    'Run these commands to confirm WorkLog is ready:',
    '',
    '```sh',
    'worklog read --active',
    'worklog handoff',
    '```',
    '',
    '> Want automatic `worklog init` support for your agent? Run `worklog feedback` to request it.',
  ].join('\n');
};
