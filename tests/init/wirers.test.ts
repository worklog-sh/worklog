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

    // Parent-directory symlink escape (.cursor -> outsideDir) and dangling symlink parent.
    const outsideDir = await makeTempDir();
    await fs.symlink(outsideDir, path.join(repoRoot, '.cursor'));
    const cursorRulePath = path.join(repoRoot, '.cursor', 'rules', 'worklog.mdc');

    const detected = baseDetected(homeDir, {
      git: { inRepo: true, root: repoRoot, isTrackedHooksPath: false },
      cursor: { detected: true, mcpPath: path.join(homeDir, '.cursor', 'mcp.json'), rulesPath: cursorRulePath },
      claudeCode: { detected: false, mcpPath: path.join(homeDir, '.claude.json') },
      copilot: { detected: true, instructionsPath: copilotPath },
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
    expect(prompt).toContain(' -- "Committed:');
    expect(prompt).toContain('# WorkLog Agent Playbook');
    expect(prompt).toContain('worklog feedback');
    expect(prompt).not.toContain(secretHome);
  });
});
