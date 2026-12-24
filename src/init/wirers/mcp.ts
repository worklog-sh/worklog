import path from 'node:path';
import type { TelemetryAgent } from '../../core/index.js';
import type { DetectedEnvironment, InitOptions, WireStepResult } from '../types.js';
import { checkSafeTargetPath, readOptionalFile, writeFileAtomic } from './fs-utils.js';

const PRIVATE_CONFIG_MODE = 0o600;

export type McpServerEntry = {
  readonly command: string;
  readonly args: readonly string[];
};

export type CopilotCliMcpServerEntry = McpServerEntry & {
  readonly type: 'local';
  readonly tools: readonly string[];
};

export type VsCodeMcpServerEntry = McpServerEntry & {
  readonly type: 'stdio';
};

export type McpServersKey = 'mcpServers' | 'servers';

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

/** Returns the WorkLog MCP server command entry using global `worklog` or `npx` fallback. */
export const buildMcpServerEntry = (worklogOnPath: boolean): McpServerEntry => {
  return worklogOnPath
    ? { command: 'worklog', args: ['mcp'] }
    : { command: 'npx', args: ['-y', '@worklog-sh/worklog', 'mcp'] };
};

export const formatMcpSnippet = (entry: Readonly<Record<string, unknown>>): string => {
  return `"worklog": ${JSON.stringify(entry)}`;
};

/** Copilot CLI requires `type` and an explicit `tools` allow-list on every MCP server entry. */
export const buildCopilotCliMcpEntry = (worklogOnPath: boolean): CopilotCliMcpServerEntry => {
  return { type: 'local', ...buildMcpServerEntry(worklogOnPath), tools: ['*'] };
};

/** VS Code Copilot MCP config requires `type: "stdio"` under the top-level `"servers"` key. */
export const buildVsCodeMcpEntry = (worklogOnPath: boolean): VsCodeMcpServerEntry => {
  return { type: 'stdio', ...buildMcpServerEntry(worklogOnPath) };
};

const isSameMcpEntry = (existing: unknown, expected: Readonly<Record<string, unknown>>): boolean => {
  if (!isPlainObject(existing)) {
    return false;
  }
  return Object.entries(expected)
    .every(([key, value]) => JSON.stringify(existing[key]) === JSON.stringify(value));
};

type McpTargetInput = {
  readonly label: string;
  readonly filePath: string;
  readonly allowedRoot?: string;
  readonly entry: Readonly<Record<string, unknown>>;
  readonly serversKey?: McpServersKey;
  readonly dryRun: boolean;
  readonly agent: TelemetryAgent;
};

const buildMcpStep = async (input: McpTargetInput): Promise<WireStepResult> => {
  const { label, filePath, allowedRoot, entry, dryRun } = input;
  const serversKey: McpServersKey = input.serversKey ?? 'mcpServers';
  const snippet = formatMcpSnippet(entry);
  const safety = await checkSafeTargetPath(filePath, allowedRoot);
  if (!safety.safe) {
    return {
      category: 'mcp',
      target: label,
      path: filePath,
      status: 'warning',
      detail: `${safety.reason}; add manually under "${serversKey}": ${snippet}`,
    };
  }
  const existingText = await readOptionalFile(filePath);

  if (existingText === undefined) {
    const nextContent = `${JSON.stringify({ [serversKey]: { worklog: entry } }, null, 2)}\n`;
    if (!dryRun) {
      await writeFileAtomic(filePath, nextContent, { maxMode: PRIVATE_CONFIG_MODE });
    }
    return {
      category: 'mcp',
      target: label,
      path: filePath,
      status: 'wired',
      detail: dryRun ? 'Would create MCP config with worklog server' : 'Created MCP config with worklog server',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(existingText.replace(/^\uFEFF/, ''));
  } catch {
    return {
      category: 'mcp',
      target: label,
      path: filePath,
      status: 'warning',
      detail: `Invalid JSON (left untouched); add manually under "${serversKey}": ${snippet}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      category: 'mcp',
      target: label,
      path: filePath,
      status: 'warning',
      detail: `Root JSON must be an object (left untouched); add manually under "${serversKey}": ${snippet}`,
    };
  }

  const rawServers = parsed[serversKey];
  if (rawServers !== undefined && !isPlainObject(rawServers)) {
    return {
      category: 'mcp',
      target: label,
      path: filePath,
      status: 'warning',
      detail: `"${serversKey}" is not an object (left untouched); add manually: ${snippet}`,
    };
  }

  const servers: Record<string, unknown> = rawServers === undefined ? {} : { ...rawServers };
  if (isSameMcpEntry(servers.worklog, entry)) {
    return {
      category: 'mcp',
      target: label,
      path: filePath,
      status: 'already_configured',
      detail: 'MCP server already configured',
    };
  }

  const merged: Record<string, unknown> = {
    ...parsed,
    [serversKey]: {
      ...servers,
      worklog: entry,
    },
  };

  if (!dryRun) {
    await writeFileAtomic(filePath, `${JSON.stringify(merged, null, 2)}\n`, { maxMode: PRIVATE_CONFIG_MODE });
  }

  return {
    category: 'mcp',
    target: label,
    path: filePath,
    status: 'wired',
    detail: dryRun ? 'Would merge worklog MCP server' : 'Merged worklog MCP server',
  };
};

const wireSingleMcpTarget = async (input: McpTargetInput): Promise<WireStepResult> => {
  return { ...(await buildMcpStep(input)), agent: input.agent };
};

/** Idempotently wires the WorkLog MCP server into detected Cursor, Claude Code, VS Code Copilot, Copilot CLI, and Antigravity configs. */
export const wireMcpConfigs = async (
  detected: DetectedEnvironment,
  options: Pick<InitOptions, 'dryRun' | 'skipMcp'>,
): Promise<readonly WireStepResult[]> => {
  if (options.skipMcp === true) {
    return [{
      category: 'mcp',
      target: 'MCP servers',
      status: 'skipped',
      detail: 'Skipped via --skip-mcp',
    }];
  }

  const entry = buildMcpServerEntry(detected.worklogOnPath);
  const dryRun = options.dryRun === true;
  const steps: WireStepResult[] = [];

  if (detected.cursor.detected) {
    steps.push(await wireSingleMcpTarget({
      label: 'Cursor MCP (~/.cursor/mcp.json)',
      filePath: detected.cursor.mcpPath,
      allowedRoot: path.dirname(path.dirname(detected.cursor.mcpPath)),
      entry,
      dryRun,
      agent: 'cursor',
    }));
  }

  if (detected.claudeCode.detected) {
    steps.push(await wireSingleMcpTarget({
      label: 'Claude Code MCP (~/.claude.json)',
      filePath: detected.claudeCode.mcpPath,
      allowedRoot: path.dirname(detected.claudeCode.mcpPath),
      entry,
      dryRun,
      agent: 'claude-code',
    }));
  }

  if (detected.copilot.detected) {
    const vsCodeEntry = buildVsCodeMcpEntry(detected.worklogOnPath);
    for (const target of detected.copilot.mcpTargets) {
      steps.push(await wireSingleMcpTarget({
        label: target.label,
        filePath: target.path,
        allowedRoot: path.dirname(path.dirname(target.path)),
        entry: vsCodeEntry,
        serversKey: 'servers',
        dryRun,
        agent: 'vscode',
      }));
    }
  }

  if (detected.copilotCli.detected) {
    steps.push(await wireSingleMcpTarget({
      label: `Copilot CLI MCP (${detected.copilotCli.displayDir}/mcp-config.json)`,
      filePath: detected.copilotCli.mcpPath,
      allowedRoot: path.dirname(path.dirname(detected.copilotCli.mcpPath)),
      entry: buildCopilotCliMcpEntry(detected.worklogOnPath),
      dryRun,
      agent: 'copilot-cli',
    }));
  }

  if (detected.antigravity.detected) {
    for (const target of detected.antigravity.mcpTargets) {
      steps.push(await wireSingleMcpTarget({
        label: target.label,
        filePath: target.path,
        allowedRoot: target.allowedRoot ?? path.dirname(path.dirname(target.path)),
        entry,
        dryRun,
        agent: 'antigravity',
      }));
    }
  }

  if (steps.length === 0) {
    steps.push({
      category: 'mcp',
      target: 'MCP servers',
      status: 'skipped',
      detail: 'No Cursor, Claude Code, VS Code Copilot, Copilot CLI, or Antigravity installation detected',
    });
  }

  return steps;
};
