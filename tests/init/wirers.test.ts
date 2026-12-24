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
  copilot: { detected: false, mcpTargets: [] },
  copilotCli: {
    detected: false,
    displayDir: '~/.copilot',
    mcpPath: path.join(homeDir, '.copilot', 'mcp-config.json'),
    skillPath: path.join(homeDir, '.copilot', 'skills', 'worklog', 'SKILL.md'),
  },
  gemini: { detected: false, instructionsPath: path.join(homeDir, '.gemini', 'GEMINI.md') },
  antigravity: {
    detected: false,
    mcpTargets: [],
    skillPath: path.join(homeDir, '.gemini', 'config', 'skills', 'worklog', 'SKILL.md'),
  },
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

  it.skipIf(process.platform === 'win32')('preserves 0o600 permissions on MCP configs and refuses symlink targets', async () => {
    const homeDir = await makeTempDir();
    const claudePath = path.join(homeDir, '.claude.json');
    await fs.writeFile(claudePath, JSON.stringify({ mcpServers: { other: { command: 'x', args: [] } } }), { mode: 0o600 });
    await fs.chmod(claudePath, 0o600);

    const secretTarget = path.join(homeDir, 'secret-outside.json');
    await fs.writeFile(secretTarget, '{"secret":"do-not-touch"}\n', { mode: 0o600 });
    const cursorMcp = path.join(homeDir, '.cursor', 'mcp.json');
    await fs.mkdir(path.dirname(cursorMcp), { recursive: true });
    await fs.symlink(secretTarget, cursorMcp);

    const detected = baseDetected(homeDir);
    const steps = await wireMcpConfigs(detected, {});

    const cursorStep = steps.find((step) => step.path === cursorMcp);
    const claudeStep = steps.find((step) => step.path === claudePath);
    expect(cursorStep?.status).toBe('warning');
    expect(claudeStep?.status).toBe('wired');
    expect((await fs.lstat(claudePath)).mode & 0o777).toBe(0o600);
    expect((await fs.lstat(cursorMcp)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(secretTarget, 'utf8')).toBe('{"secret":"do-not-touch"}\n');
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

  it('merges a VS Code Copilot entry under "servers" with type "stdio", preserving inputs and other servers', async () => {
    const homeDir = await makeTempDir();
    const vsCodeMcpPath = path.join(homeDir, 'Code', 'User', 'mcp.json');
    await fs.mkdir(path.dirname(vsCodeMcpPath), { recursive: true });
    await fs.writeFile(
      vsCodeMcpPath,
      JSON.stringify({
        inputs: [{ id: 'apiKey', type: 'promptString' }],
        servers: {
          other: { type: 'http', url: 'https://example.test/mcp' },
          worklog: { command: 'worklog', args: ['mcp'] },
        },
      }),
      'utf8',
    );

    const detected = baseDetected(homeDir, {
      cursor: { detected: false, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
      claudeCode: { detected: false, mcpPath: path.join(homeDir, '.claude.json') },
      copilot: {
        detected: true,
        mcpTargets: [{ label: 'VS Code Copilot MCP (User/mcp.json)', path: vsCodeMcpPath }],
      },
    });

    const first = await wireMcpConfigs(detected, {});
    expect(first.map((step) => step.status)).toEqual(['wired']);
    const written = JSON.parse(await fs.readFile(vsCodeMcpPath, 'utf8')) as {
      inputs: unknown;
      servers: unknown;
    };
    expect(written.inputs).toEqual([{ id: 'apiKey', type: 'promptString' }]);
    expect(written.servers).toEqual({
      other: { type: 'http', url: 'https://example.test/mcp' },
      worklog: { type: 'stdio', command: 'worklog', args: ['mcp'] },
    });

    const second = await wireMcpConfigs(detected, {});
    expect(second.map((step) => step.status)).toEqual(['already_configured']);

    // Malformed VS Code JSON warns with the "servers" key.
    await fs.writeFile(vsCodeMcpPath, '{ broken', 'utf8');
    const broken = await wireMcpConfigs(detected, {});
    expect(broken[0]?.status).toBe('warning');
    expect(broken[0]?.detail).toContain('"servers"');
    expect(broken[0]?.detail).toContain('"type":"stdio"');
  });

  it('writes no VS Code mcp.json when copilot is detected only via repo instructions (empty mcpTargets)', async () => {
    const homeDir = await makeTempDir();
    const detected = baseDetected(homeDir, {
      cursor: { detected: false, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
      claudeCode: { detected: false, mcpPath: path.join(homeDir, '.claude.json') },
      copilot: {
        detected: true,
        instructionsPath: path.join(homeDir, 'repo', '.github', 'copilot-instructions.md'),
        mcpTargets: [],
      },
    });

    const results = await wireMcpConfigs(detected, {});
    expect(results).toHaveLength(1);
    expect(results[0]?.status).toBe('skipped');
    expect(await fs.readdir(homeDir)).toEqual([]);
  });

  it('merges Antigravity global and T3 Code MCP configs while preserving existing servers', async () => {
    const homeDir = await makeTempDir();
    const globalMcpPath = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
    const t3McpPath = path.join(homeDir, '.t3', 'userdata', 'providers', 'antigravity', 'inst1', 'config', 'mcp_config.json');
    await Promise.all([
      fs.mkdir(path.dirname(globalMcpPath), { recursive: true }),
      fs.mkdir(path.dirname(t3McpPath), { recursive: true }),
    ]);
    const existing = { mcpServers: { other: { url: 'https://example.test/mcp' } } };
    await fs.writeFile(globalMcpPath, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');
    await fs.writeFile(t3McpPath, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');

    const detected = baseDetected(homeDir, {
      cursor: { detected: false, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
      claudeCode: { detected: false, mcpPath: path.join(homeDir, '.claude.json') },
      antigravity: {
        detected: true,
        mcpTargets: [
          { label: 'Antigravity MCP (~/.gemini/config/mcp_config.json)', path: globalMcpPath, allowedRoot: homeDir },
          { label: 'Antigravity MCP (T3 Code)', path: t3McpPath, allowedRoot: homeDir },
        ],
        skillPath: path.join(homeDir, '.gemini', 'config', 'skills', 'worklog', 'SKILL.md'),
      },
    });

    const first = await wireMcpConfigs(detected, {});
    expect(first.map((step) => step.status)).toEqual(['wired', 'wired']);
    for (const filePath of [globalMcpPath, t3McpPath]) {
      const written = JSON.parse(await fs.readFile(filePath, 'utf8')) as { mcpServers: Record<string, unknown> };
      expect(written.mcpServers.other).toEqual({ url: 'https://example.test/mcp' });
      expect(written.mcpServers.worklog).toEqual({ command: 'worklog', args: ['mcp'] });
    }

    const second = await wireMcpConfigs(detected, {});
    expect(second.map((step) => step.status)).toEqual(['already_configured', 'already_configured']);
  });

  it('tags each target with its telemetry agent and leaves skipped or unwired agents untagged', async () => {
    const homeDir = await makeTempDir();
    const detected = baseDetected(homeDir);

    const mcpSteps = await wireMcpConfigs(detected, {});
    expect(mcpSteps.map((step) => [step.agent, step.status])).toEqual([['cursor', 'wired'], ['claude-code', 'wired']]);

    // With --skip-mcp, Claude Code (MCP-only) and Cursor without a rules path produce no tagged steps.
    const skipped = [
      ...await wireMcpConfigs(detected, { skipMcp: true }),
      ...await wireSkillFiles(detected, { homeDir }, {}),
    ];
    expect(skipped.every((step) => step.agent === undefined)).toBe(true);
  });
});

describe('wireSkillFiles symlink protection', () => {
  it.skipIf(process.platform === 'win32')('refuses symlinked repo skill files and parent directory escapes', async () => {
    const homeDir = await makeTempDir();
    const repoRoot = path.join(homeDir, 'repo');
    const outsideSecret = path.join(homeDir, 'id_rsa');
    await fs.writeFile(outsideSecret, 'PRIVATE_KEY_MATERIAL\n', { mode: 0o600 });

    const githubDir = path.join(repoRoot, '.github');
    await fs.mkdir(githubDir, { recursive: true });
    const copilotPath = path.join(githubDir, 'copilot-instructions.md');
    await fs.symlink(outsideSecret, copilotPath);

    // Parent-directory symlink escape (.cursor -> outsideDir).
    const outsideDir = await makeTempDir();
    await fs.symlink(outsideDir, path.join(repoRoot, '.cursor'));
    const cursorRulePath = path.join(repoRoot, '.cursor', 'rules', 'worklog.mdc');

    const detected = baseDetected(homeDir, {
      git: { inRepo: true, root: repoRoot, isTrackedHooksPath: false },
      cursor: { detected: true, mcpPath: path.join(homeDir, '.cursor', 'mcp.json'), rulesPath: cursorRulePath },
      claudeCode: { detected: false, mcpPath: path.join(homeDir, '.claude.json') },
      copilot: { detected: true, instructionsPath: copilotPath, mcpTargets: [] },
    });

    const steps = await wireSkillFiles(detected, { homeDir }, {});
    expect(steps).toHaveLength(2);
    expect(steps.every((step) => step.status === 'warning')).toBe(true);
    expect((await fs.lstat(copilotPath)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(outsideSecret, 'utf8')).toBe('PRIVATE_KEY_MATERIAL\n');
    await expect(fs.access(path.join(outsideDir, 'rules'))).rejects.toThrow();

    // Parent-directory symlink escape in MCP config (~/.cursor -> outsideDir).
    await fs.symlink(outsideDir, path.join(homeDir, '.cursor'));
    const mcpSteps = await wireMcpConfigs(detected, {});
    expect(mcpSteps[0]?.status).toBe('warning');
    await expect(fs.access(path.join(outsideDir, 'mcp.json'))).rejects.toThrow();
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

    // Updating an existing WorkLog-owned skill preserves YAML frontmatter and updates the marker block in place.
    const outdated = `---\nname: worklog\ndescription: Custom frontmatter\n---\n\n${SKILL_START_MARKER}\n# Old\n${SKILL_END_MARKER}\n`;
    await fs.writeFile(skillPath, outdated, 'utf8');
    const updated = await wireSkillFiles(detected, { homeDir }, {});
    expect(updated.map((step) => step.status)).toEqual(['wired']);
    const updatedContent = await fs.readFile(skillPath, 'utf8');
    expect(updatedContent).toContain('description: Custom frontmatter');
    expect(updatedContent).not.toContain('# Old');

    const foreign = '---\nname: worklog\ndescription: Someone else\'s skill\n---\n# Custom\n';
    await fs.writeFile(skillPath, foreign, 'utf8');
    const third = await wireSkillFiles(detected, { homeDir }, {});
    expect(third.map((step) => step.status)).toEqual(['warning']);
    expect(await fs.readFile(skillPath, 'utf8')).toBe(foreign);

    // A foreign skill mentioning the start marker inline in prose must still be left untouched.
    const foreignWithInlineMarker = `---\nname: worklog\ndescription: Docs\n---\nMentions \`${SKILL_START_MARKER}\` inline.\n`;
    await fs.writeFile(skillPath, foreignWithInlineMarker, 'utf8');
    const inlineResult = await wireSkillFiles(detected, { homeDir }, {});
    expect(inlineResult.map((step) => step.status)).toEqual(['warning']);
    expect(await fs.readFile(skillPath, 'utf8')).toBe(foreignWithInlineMarker);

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

describe('wireSkillFiles (Antigravity)', () => {
  it('creates a standalone Antigravity skill with frontmatter, is idempotent, and leaves foreign skills untouched', async () => {
    const homeDir = await makeTempDir();
    const detected = baseDetected(homeDir, {
      cursor: { detected: false, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
      antigravity: {
        detected: true,
        mcpTargets: [],
        skillPath: path.join(homeDir, '.gemini', 'config', 'skills', 'worklog', 'SKILL.md'),
      },
    });
    const skillPath = detected.antigravity.skillPath;

    const first = await wireSkillFiles(detected, { homeDir }, {});
    expect(first.map((step) => step.status)).toEqual(['wired']);
    expect(first[0]?.target).toBe('Antigravity skill (~/.gemini/config/skills/worklog/SKILL.md)');
    const content = await fs.readFile(skillPath, 'utf8');
    expect(content).toMatch(/^---\nname: worklog\ndescription: .+\n---\n\n<!-- >>> worklog-skill-start -->\n/);
    expect(content.trimEnd().endsWith(SKILL_END_MARKER)).toBe(true);

    const second = await wireSkillFiles(detected, { homeDir }, {});
    expect(second.map((step) => step.status)).toEqual(['already_configured']);
    expect(await fs.readFile(skillPath, 'utf8')).toBe(content);

    // A foreign skill without WorkLog markers is preserved with a warning.
    const foreign = '---\nname: worklog\ndescription: Custom\n---\n# Hand-written\n';
    await fs.writeFile(skillPath, foreign, 'utf8');
    const third = await wireSkillFiles(detected, { homeDir }, {});
    expect(third.map((step) => step.status)).toEqual(['warning']);
    expect(await fs.readFile(skillPath, 'utf8')).toBe(foreign);
  });

  it.skipIf(process.platform === 'win32')('refuses symlink escapes for Antigravity MCP and skill targets', async () => {
    const homeDir = await makeTempDir();
    const outsideDir = await makeTempDir();
    await fs.mkdir(path.join(homeDir, '.gemini'), { recursive: true });
    await fs.symlink(outsideDir, path.join(homeDir, '.gemini', 'config'));

    const globalMcpPath = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
    const skillPath = path.join(homeDir, '.gemini', 'config', 'skills', 'worklog', 'SKILL.md');
    const detected = baseDetected(homeDir, {
      cursor: { detected: false, mcpPath: path.join(homeDir, '.cursor', 'mcp.json') },
      claudeCode: { detected: false, mcpPath: path.join(homeDir, '.claude.json') },
      antigravity: {
        detected: true,
        mcpTargets: [{ label: 'Antigravity MCP (~/.gemini/config/mcp_config.json)', path: globalMcpPath, allowedRoot: homeDir }],
        skillPath,
      },
    });

    const mcpSteps = await wireMcpConfigs(detected, {});
    expect(mcpSteps.map((s) => s.status)).toEqual(['warning']);
    const skillSteps = await wireSkillFiles(detected, { homeDir }, {});
    expect(skillSteps.map((s) => s.status)).toEqual(['warning']);
    expect(await fs.readdir(outsideDir)).toEqual([]);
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
    expect(prompt).toContain('"servers"');
    expect(prompt).toContain('"type": "stdio"');
    expect(prompt).toContain('"type": "local"');
    expect(prompt).toContain('"tools"');
    expect(prompt).not.toContain('post-commit');
    expect(prompt).not.toContain('.husky/');
    expect(prompt).toContain('# WorkLog Agent Playbook');
    expect(prompt).toContain('worklog feedback');
    expect(prompt).not.toContain(secretHome);
  });
});
