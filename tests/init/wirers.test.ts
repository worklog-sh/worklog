import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAgentSetupPrompt,
  buildMcpServerEntry,
  SKILL_END_MARKER,
  SKILL_START_MARKER,
  upsertSkillBlock,
  wireMcpConfigs,
  wireSkillFiles,
  type DetectedEnvironment,
} from '../../src/init/index.js';

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'worklog-init-wirers-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const baseDetected = (homeDir: string, overrides: Partial<DetectedEnvironment> = {}): DetectedEnvironment => ({
  git: { inRepo: true, root: path.join(homeDir, 'repo'), isTrackedHooksPath: false },
  worklogOnPath: true,
  cursor: { detected: true, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
  claudeCode: { detected: true, mcpPath: path.join(homeDir, '.claude.json') },
  copilot: { detected: false },
  copilotCli: {
    detected: false,
    displayDir: '~/.copilot',
    mcpPath: path.join(homeDir, '.copilot', 'mcp-config.json'),
    skillPath: path.join(homeDir, '.copilot', 'skills', 'worklog', 'SKILL.md'),
  },
  gemini: { detected: false, instructionsPath: path.join(homeDir, '.gemini', 'GEMINI.md') },
  ...overrides,
});

describe('wireMcpConfigs', () => {
  it('uses npx fallback when worklog is not on PATH and preserves existing servers and keys', async () => {
    const homeDir = await makeTempDir();
    const claudePath = path.join(homeDir, '.claude.json');
    await fs.writeFile(
      claudePath,
      JSON.stringify({
        numStartups: 42,
        mcpServers: { other: { command: 'node', args: ['other.js'] } },
      }, null, 2),
      'utf8',
    );

    const detected = baseDetected(homeDir, {
      worklogOnPath: false,
      cursor: { detected: false, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
    });

    const first = await wireMcpConfigs(detected, {});
    expect(first).toHaveLength(1);
    expect(first[0]?.status).toBe('wired');

    const written = JSON.parse(await fs.readFile(claudePath, 'utf8')) as Record<string, unknown>;
    expect(written.numStartups).toBe(42);
    expect(written.mcpServers).toEqual({
      other: { command: 'node', args: ['other.js'] },
      worklog: buildMcpServerEntry(false),
    });

    const second = await wireMcpConfigs(detected, {});
    expect(second[0]?.status).toBe('already_configured');
  });

  it('never overwrites malformed JSON and returns a pasteable snippet warning', async () => {
    const homeDir = await makeTempDir();
    const cursorMcp = path.join(homeDir, '.cursor', 'mcp.json');
    await fs.mkdir(path.dirname(cursorMcp), { recursive: true });
    const broken = '{ "mcpServers": { broken json ';
    await fs.writeFile(cursorMcp, broken, 'utf8');

    const detected = baseDetected(homeDir, {
      claudeCode: { detected: false, mcpPath: path.join(homeDir, '.claude.json') },
    });

    const results = await wireMcpConfigs(detected, {});
    expect(results[0]?.status).toBe('warning');
    expect(results[0]?.detail).toContain('"worklog": {"command":"worklog","args":["mcp"]}');
    expect(await fs.readFile(cursorMcp, 'utf8')).toBe(broken);
  });

  it('merges a Copilot CLI entry with type and tools, keeping other servers', async () => {
    const homeDir = await makeTempDir();
    const detected = baseDetected(homeDir, {
      cursor: { detected: false, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
      claudeCode: { detected: false, mcpPath: path.join(homeDir, '.claude.json') },
    });
    const copilotCli = { ...detected.copilotCli, detected: true };
    const other = { type: 'http', url: 'https://example.test/mcp', tools: ['*'] };
    await fs.mkdir(path.dirname(copilotCli.mcpPath), { recursive: true });
    // A stale entry missing `tools` must be replaced, not reported as configured.
    await fs.writeFile(
      copilotCli.mcpPath,
      JSON.stringify({ mcpServers: { other, worklog: { command: 'worklog', args: ['mcp'] } } }),
      'utf8',
    );

    const first = await wireMcpConfigs({ ...detected, copilotCli }, {});
    expect(first.map((step) => step.status)).toEqual(['wired']);
    const written = JSON.parse(await fs.readFile(copilotCli.mcpPath, 'utf8')) as { mcpServers: unknown };
    expect(written.mcpServers).toEqual({
      other,
      worklog: { type: 'local', command: 'worklog', args: ['mcp'], tools: ['*'] },
    });

    const second = await wireMcpConfigs({ ...detected, copilotCli }, {});
    expect(second.map((step) => step.status)).toEqual(['already_configured']);
  });
});

describe('wireSkillFiles (Copilot CLI)', () => {
  it('creates a standalone skill with frontmatter, is idempotent, and never touches a foreign skill', async () => {
    const homeDir = await makeTempDir();
    const base = baseDetected(homeDir, {
      cursor: { detected: false, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
    });
    const detected = { ...base, copilotCli: { ...base.copilotCli, detected: true } };
    const skillPath = detected.copilotCli.skillPath;

    const first = await wireSkillFiles(detected, { homeDir }, {});
    expect(first.map((step) => step.status)).toEqual(['wired']);
    const content = await fs.readFile(skillPath, 'utf8');
    expect(content).toMatch(/^---\nname: worklog\ndescription: .+\n---\n\n<!-- >>> worklog-skill-start -->\n/);
    expect(content.trimEnd().endsWith(SKILL_END_MARKER)).toBe(true);

    const second = await wireSkillFiles(detected, { homeDir }, {});
    expect(second.map((step) => step.status)).toEqual(['already_configured']);
    expect(await fs.readFile(skillPath, 'utf8')).toBe(content);

    const foreign = '---\nname: worklog\ndescription: Someone else\'s skill\n---\n# Custom\n';
    await fs.writeFile(skillPath, foreign, 'utf8');
    const third = await wireSkillFiles(detected, { homeDir }, {});
    expect(third.map((step) => step.status)).toEqual(['warning']);
    expect(await fs.readFile(skillPath, 'utf8')).toBe(foreign);

    // A custom COPILOT_HOME is shown in the label, and a template without frontmatter falls back to a valid one.
    const customDir = path.join(homeDir, 'custom-copilot');
    const templatePath = path.join(homeDir, 'bare-template.md');
    await fs.writeFile(templatePath, '# Bare playbook\n', 'utf8');
    const custom = {
      ...detected,
      copilotCli: {
        detected: true,
        displayDir: customDir,
        mcpPath: path.join(customDir, 'mcp-config.json'),
        skillPath: path.join(customDir, 'skills', 'worklog', 'SKILL.md'),
      },
    };
    const [customStep] = await wireSkillFiles(custom, { homeDir, skillTemplatePath: templatePath }, {});
    expect(customStep?.target).toBe(`Copilot CLI skill (${customDir}/skills/worklog/SKILL.md)`);
    expect(await fs.readFile(custom.copilotCli.skillPath, 'utf8')).toMatch(/^---\nname: worklog\ndescription: .+\n---\n\n/);
    const [customMcp] = await wireMcpConfigs({ ...custom, cursor: { ...custom.cursor, detected: false }, claudeCode: { ...custom.claudeCode, detected: false } }, { dryRun: true });
    expect(customMcp?.target).toBe(`Copilot CLI MCP (${customDir}/mcp-config.json)`);
  });
});

describe('upsertSkillBlock', () => {
  it('creates, appends, updates in place, and rejects malformed markers', () => {
    const created = upsertSkillBlock(undefined, '# Playbook\nUse wl.');
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.action).toBe('created');
    expect(created.content).toContain(SKILL_START_MARKER);
    expect(created.content).toContain(SKILL_END_MARKER);

    const unchanged = upsertSkillBlock(created.content, '# Playbook\nUse wl.');
    expect(unchanged.ok).toBe(true);
    if (unchanged.ok) {
      expect(unchanged.action).toBe('unchanged');
      expect(unchanged.content).toBe(created.content);
    }

    const existingUser = '# My Custom Rules\nAlways use strict mode.\n';
    const appended = upsertSkillBlock(existingUser, '# Playbook v1');
    expect(appended.ok).toBe(true);
    if (!appended.ok) return;
    expect(appended.action).toBe('appended');
    expect(appended.content).toContain('# My Custom Rules');

    const updated = upsertSkillBlock(appended.content, '# Playbook v2');
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.action).toBe('updated');
      expect(updated.content).toContain('# My Custom Rules');
      expect(updated.content).toContain('# Playbook v2');
      expect(updated.content).not.toContain('# Playbook v1');
    }

    const malformed = upsertSkillBlock(`${SKILL_START_MARKER}\nno end`, '# Playbook');
    expect(malformed.ok).toBe(false);
  });
});

describe('buildAgentSetupPrompt', () => {
  it('generates deterministic prompt with no leaked home paths', () => {
    const secretHome = '/Users/private-dev-name-xyz';
    const detected = baseDetected(secretHome, {
      worklogOnPath: false,
      git: { inRepo: true, root: `${secretHome}/secret-repo`, isTrackedHooksPath: true },
    });

    const prompt = buildAgentSetupPrompt(detected, '# WorkLog Agent Playbook\nRun worklog handoff.');
    expect(prompt).toContain('"@worklog-sh/worklog"');
    expect(prompt).toContain('.husky/');
    expect(prompt).toContain('# WorkLog Agent Playbook');
    expect(prompt).toContain('worklog feedback');
    expect(prompt).not.toContain(secretHome);
  });
});
