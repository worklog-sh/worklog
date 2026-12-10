import fs from 'node:fs/promises';
import path from 'node:path';
import type { DetectedEnvironment, InitOptions, WireStepResult } from '../types.js';

export type McpServerEntry = {
  readonly command: string;
  readonly args: readonly string[];
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

/** Returns the WorkLog MCP server command entry using global `worklog` or `npx` fallback. */
export const buildMcpServerEntry = (worklogOnPath: boolean): McpServerEntry => {
  return worklogOnPath
    ? { command: 'worklog', args: ['mcp'] }
    : { command: 'npx', args: ['-y', '@worklog-sh/worklog', 'mcp'] };
};

export const formatMcpSnippet = (entry: McpServerEntry): string => {
  return `"worklog": ${JSON.stringify(entry)}`;
};

const isSameMcpEntry = (existing: unknown, expected: McpServerEntry): boolean => {
  if (!isPlainObject(existing)) {
    return false;
  }
  if (existing.command !== expected.command || !Array.isArray(existing.args)) {
    return false;
  }
  return existing.args.length === expected.args.length
    && existing.args.every((arg, index) => arg === expected.args[index]);
};

const writeFileAtomic = async (filePath: string, content: string): Promise<void> => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.worklog-tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(tempPath, content, 'utf8');
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
};

const readOptionalFile = async (filePath: string): Promise<string | undefined> => {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
};

const wireSingleMcpTarget = async (input: {
  readonly label: string;
  readonly filePath: string;
  readonly entry: McpServerEntry;
  readonly dryRun: boolean;
}): Promise<WireStepResult> => {
  const { label, filePath, entry, dryRun } = input;
  const snippet = formatMcpSnippet(entry);
  const existingText = await readOptionalFile(filePath);

  if (existingText === undefined) {
    const nextContent = `${JSON.stringify({ mcpServers: { worklog: entry } }, null, 2)}\n`;
    if (!dryRun) {
      await writeFileAtomic(filePath, nextContent);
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
      detail: `Invalid JSON (left untouched); add manually under "mcpServers": ${snippet}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      category: 'mcp',
      target: label,
      path: filePath,
      status: 'warning',
      detail: `Root JSON must be an object (left untouched); add manually under "mcpServers": ${snippet}`,
    };
  }

  const rawServers = parsed.mcpServers;
  if (rawServers !== undefined && !isPlainObject(rawServers)) {
    return {
      category: 'mcp',
      target: label,
      path: filePath,
      status: 'warning',
      detail: `"mcpServers" is not an object (left untouched); add manually: ${snippet}`,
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
    mcpServers: {
      ...servers,
      worklog: entry,
    },
  };

  if (!dryRun) {
    await writeFileAtomic(filePath, `${JSON.stringify(merged, null, 2)}\n`);
  }

  return {
    category: 'mcp',
    target: label,
    path: filePath,
    status: 'wired',
    detail: dryRun ? 'Would merge worklog MCP server' : 'Merged worklog MCP server',
  };
};

/** Idempotently wires the WorkLog MCP server into detected Cursor and Claude Code configs. */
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
      entry,
      dryRun,
    }));
  }

  if (detected.claudeCode.detected) {
    steps.push(await wireSingleMcpTarget({
      label: 'Claude Code MCP (~/.claude.json)',
      filePath: detected.claudeCode.mcpPath,
      entry,
      dryRun,
    }));
  }

  if (steps.length === 0) {
    steps.push({
      category: 'mcp',
      target: 'MCP servers',
      status: 'skipped',
      detail: 'No Cursor or Claude Code installation detected',
    });
  }

  return steps;
};
