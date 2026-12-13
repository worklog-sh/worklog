import type { DetectedEnvironment } from './types.js';
import { buildCopilotCliMcpEntry, buildMcpServerEntry, buildVsCodeMcpEntry } from './wirers/mcp.js';

const HOOK_ONE_LINER =
  'worklog add --source git --branch "$(git rev-parse --abbrev-ref HEAD)" -- "Committed: $(git log -1 --pretty=%s)" >/dev/null 2>&1 || true';

/** Builds a deterministic, privacy-safe Markdown setup prompt for any coding agent. */
export const buildAgentSetupPrompt = (
  detected: DetectedEnvironment,
  skillBody: string,
): string => {
  const mcpEntry = buildMcpServerEntry(detected.worklogOnPath);
  const mcpJson = JSON.stringify({ mcpServers: { worklog: mcpEntry } }, null, 2);
  const vsCodeMcpJson = JSON.stringify({ servers: { worklog: buildVsCodeMcpEntry(detected.worklogOnPath) } }, null, 2);
  const copilotCliMcpJson = JSON.stringify({ mcpServers: { worklog: buildCopilotCliMcpEntry(detected.worklogOnPath) } }, null, 2);

  const hookGuidance = !detected.git.inRepo
    ? '- This directory is not a Git repository yet. Once initialized, run `worklog init --yes` inside the repo to wire the passive `post-commit` hook.'
    : detected.git.isTrackedHooksPath
      ? `- This repo uses a Git-tracked \`core.hooksPath\` (e.g., \`.husky/\`). Do not overwrite tracked files automatically; add this line to your \`post-commit\` hook:\n\n\`\`\`sh\n${HOOK_ONE_LINER}\n\`\`\``
      : '- Run `worklog init --yes --skip-mcp --skip-skills` to install the passive `post-commit` Git hook (or add the hook snippet to `.git/hooks/post-commit`).';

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
    '## 2. Configure the Passive `post-commit` Git Hook',
    '',
    hookGuidance,
    '',
    '## 3. Add the WorkLog Agent Playbook to Your Rules File',
    '',
    'Place the following instructions into your agent\'s rules/instructions file (for example: `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, `~/.copilot/skills/worklog/SKILL.md`, `.windsurfrules`, `.clinerules`, or your editor\'s custom instructions):',
    '',
    '```markdown',
    skillBody.trim(),
    '```',
    '',
    '## 4. Verify Setup',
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
