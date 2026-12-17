import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultFindBinary, detectEnvironment } from '../../src/init/index.js';

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'worklog-init-detect-'));
  tempDirs.push(dir);
  return dir;
};

const initGitRepo = (repoDir: string): void => {
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('detectEnvironment', () => {
  it('returns not-in-repo and no tools in a clean directory', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const cwd = path.join(root, 'workspace');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(cwd)]);

    const detected = await detectEnvironment({
      cwd,
      homeDir,
      env: { PATH: '' },
      findBinary: async () => null,
    });

    expect(detected.git.inRepo).toBe(false);
    expect(detected.worklogOnPath).toBe(false);
    expect(detected.cursor.detected).toBe(false);
    expect(detected.claudeCode.detected).toBe(false);
    expect(detected.copilot.detected).toBe(false);
    expect(detected.copilotCli.detected).toBe(false);
    expect(detected.gemini.detected).toBe(false);
    expect(detected.antigravity.detected).toBe(false);
    expect(detected.antigravity.mcpTargets).toEqual([]);
  });

  it('detects Antigravity via ~/.gemini/antigravity, config files, agy binary, and T3 Code providers without false-positiving bare ~/.gemini', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const cwd = path.join(root, 'workspace');
    await Promise.all([fs.mkdir(path.join(homeDir, '.gemini'), { recursive: true }), fs.mkdir(cwd)]);
    const noBinaries = async (): Promise<null> => null;

    // Bare ~/.gemini belongs to Gemini CLI and must not falsely detect Antigravity.
    const bareGemini = await detectEnvironment({ cwd, homeDir, env: { PATH: '' }, findBinary: noBinaries });
    expect(bareGemini.gemini.detected).toBe(true);
    expect(bareGemini.antigravity.detected).toBe(false);
    expect(bareGemini.antigravity.mcpTargets).toEqual([]);

    // ~/.gemini/antigravity detects Antigravity with the global MCP + skill targets.
    await fs.mkdir(path.join(homeDir, '.gemini', 'antigravity'), { recursive: true });
    const fromDir = await detectEnvironment({ cwd, homeDir, env: { PATH: '' }, findBinary: noBinaries });
    expect(fromDir.antigravity).toEqual({
      detected: true,
      mcpTargets: [
        {
          label: 'Antigravity MCP (~/.gemini/config/mcp_config.json)',
          path: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
          allowedRoot: homeDir,
        },
      ],
      skillPath: path.join(homeDir, '.gemini', 'config', 'skills', 'worklog', 'SKILL.md'),
    });

    // T3 Code Antigravity provider configs are discovered alongside the global target.
    const t3ConfigA = path.join(homeDir, '.t3', 'userdata', 'providers', 'antigravity', 'aaaa1111bbbb2222', 'config');
    await fs.mkdir(t3ConfigA, { recursive: true });
    const withOneT3 = await detectEnvironment({ cwd, homeDir, env: { PATH: '' }, findBinary: noBinaries });
    expect(withOneT3.antigravity.mcpTargets).toHaveLength(2);
    expect(withOneT3.antigravity.mcpTargets[1]).toEqual({
      label: 'Antigravity MCP (T3 Code)',
      path: path.join(t3ConfigA, 'mcp_config.json'),
      allowedRoot: homeDir,
    });

    // Multiple T3 Code instances receive short-ID labels.
    const t3ConfigB = path.join(homeDir, '.t3', 'userdata', 'providers', 'antigravity', 'cccc3333dddd4444', 'config');
    await fs.mkdir(t3ConfigB, { recursive: true });
    const withTwoT3 = await detectEnvironment({ cwd, homeDir, env: { PATH: '' }, findBinary: noBinaries });
    expect(withTwoT3.antigravity.mcpTargets.map((t) => t.label)).toEqual([
      'Antigravity MCP (~/.gemini/config/mcp_config.json)',
      'Antigravity MCP (T3 Code aaaa1111)',
      'Antigravity MCP (T3 Code cccc3333)',
    ]);

    // Binary detection via `agy` or `antigravity`, config files alone, and T3-only homes.
    const emptyHome = path.join(root, 'empty-home');
    await fs.mkdir(emptyHome);
    for (const bin of ['agy', 'antigravity'] as const) {
      const fromBinary = await detectEnvironment({
        cwd,
        homeDir: emptyHome,
        env: { PATH: '' },
        findBinary: async (name) => (name === bin ? `/usr/local/bin/${bin}` : null),
      });
      expect(fromBinary.antigravity.detected).toBe(true);
      expect(fromBinary.antigravity.mcpTargets).toHaveLength(1);
    }

    const mcpOnlyHome = path.join(root, 'mcp-only-home');
    await fs.mkdir(path.join(mcpOnlyHome, '.gemini', 'config'), { recursive: true });
    await fs.writeFile(path.join(mcpOnlyHome, '.gemini', 'config', 'mcp_config.json'), '{}\n', 'utf8');
    expect((await detectEnvironment({ cwd, homeDir: mcpOnlyHome, env: { PATH: '' }, findBinary: noBinaries })).antigravity.detected).toBe(true);

    const skillsOnlyHome = path.join(root, 'skills-only-home');
    await fs.mkdir(path.join(skillsOnlyHome, '.gemini', 'config', 'skills'), { recursive: true });
    expect((await detectEnvironment({ cwd, homeDir: skillsOnlyHome, env: { PATH: '' }, findBinary: noBinaries })).antigravity.detected).toBe(true);

    const t3OnlyHome = path.join(root, 't3-only-home');
    await fs.mkdir(path.join(t3OnlyHome, '.t3', 'userdata', 'providers', 'antigravity', 'solo', 'config'), { recursive: true });
    const t3Only = await detectEnvironment({ cwd, homeDir: t3OnlyHome, env: { PATH: '' }, findBinary: noBinaries });
    expect(t3Only.antigravity.detected).toBe(true);
    expect(t3Only.antigravity.mcpTargets).toHaveLength(2);

    // Deduplicate T3 Code mcp_config.json if it symlinks to global ~/.gemini/config/mcp_config.json.
    if (process.platform !== 'win32') {
      const globalMcpPath = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
      await fs.mkdir(path.dirname(globalMcpPath), { recursive: true });
      await fs.writeFile(globalMcpPath, '{}\n', 'utf8');
      await fs.symlink(globalMcpPath, path.join(t3ConfigB, 'mcp_config.json'));
      const deduped = await detectEnvironment({ cwd, homeDir, env: { PATH: '' }, findBinary: noBinaries });
      expect(deduped.antigravity.mcpTargets.map((t) => t.label)).toEqual([
        'Antigravity MCP (~/.gemini/config/mcp_config.json)',
        'Antigravity MCP (T3 Code)',
      ]);
    }
  });

  it('detects Copilot CLI via ~/.copilot, the copilot binary, or COPILOT_HOME', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const cwd = path.join(root, 'workspace');
    const customHome = path.join(root, 'custom-copilot');
    await Promise.all([fs.mkdir(path.join(homeDir, '.copilot'), { recursive: true }), fs.mkdir(cwd), fs.mkdir(customHome)]);
    const noBinaries = async (): Promise<null> => null;

    const fromDir = await detectEnvironment({ cwd, homeDir, env: { PATH: '' }, findBinary: noBinaries });
    expect(fromDir.copilotCli).toEqual({
      detected: true,
      displayDir: '~/.copilot',
      mcpPath: path.join(homeDir, '.copilot', 'mcp-config.json'),
      skillPath: path.join(homeDir, '.copilot', 'skills', 'worklog', 'SKILL.md'),
    });

    const fromEnv = await detectEnvironment({ cwd, homeDir, env: { PATH: '', COPILOT_HOME: customHome }, findBinary: noBinaries });
    expect(fromEnv.copilotCli.detected).toBe(true);
    expect(fromEnv.copilotCli.displayDir).toBe(path.resolve(customHome));
    expect(fromEnv.copilotCli.mcpPath).toBe(path.join(customHome, 'mcp-config.json'));

    const tildeCopilot = path.join(homeDir, 'my-copilot');
    await fs.mkdir(tildeCopilot, { recursive: true });
    const fromTilde = await detectEnvironment({ cwd, homeDir, env: { PATH: '', COPILOT_HOME: '~/my-copilot' }, findBinary: noBinaries });
    expect(fromTilde.copilotCli.detected).toBe(true);
    expect(fromTilde.copilotCli.mcpPath).toBe(path.join(tildeCopilot, 'mcp-config.json'));

    const relCopilot = path.join(cwd, 'local-copilot');
    await fs.mkdir(relCopilot, { recursive: true });
    const fromRelative = await detectEnvironment({ cwd, homeDir, env: { PATH: '', COPILOT_HOME: 'local-copilot' }, findBinary: noBinaries });
    expect(fromRelative.copilotCli.detected).toBe(true);
    expect(fromRelative.copilotCli.mcpPath).toBe(path.join(relCopilot, 'mcp-config.json'));

    const emptyHome = path.join(root, 'empty-home');
    await fs.mkdir(emptyHome);
    const fromBinary = await detectEnvironment({
      cwd,
      homeDir: emptyHome,
      env: { PATH: '' },
      findBinary: async (name) => (name === 'copilot' ? '/usr/local/bin/copilot' : null),
    });
    expect(fromBinary.copilotCli.detected).toBe(true);
  });

  it('does not falsely detect Copilot from a bare .github/workflows directory', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(path.join(repoDir, '.github', 'workflows'), { recursive: true })]);
    initGitRepo(repoDir);
    await fs.writeFile(path.join(repoDir, '.github', 'workflows', 'ci.yml'), 'name: CI\n', 'utf8');

    const detected = await detectEnvironment({
      cwd: repoDir,
      homeDir,
      env: { PATH: '' },
      findBinary: async () => null,
    });

    expect(detected.copilot.detected).toBe(false);
    expect(detected.copilot.mcpTargets).toEqual([]);
  });

  it('detects Git repo, tracked .husky hooksPath, and all 4 AI tools', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    // Tracked .husky/ directory configured as core.hooksPath.
    await fs.mkdir(path.join(repoDir, '.husky'), { recursive: true });
    await fs.writeFile(path.join(repoDir, '.husky', 'post-commit'), '#!/bin/sh\necho hi\n', 'utf8');
    execFileSync('git', ['add', '.husky/post-commit'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init husky'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: repoDir, stdio: 'ignore' });

    // Tool presence signals.
    await fs.mkdir(path.join(homeDir, '.cursor'), { recursive: true });
    await fs.writeFile(path.join(homeDir, '.claude.json'), '{}\n', 'utf8');
    await fs.mkdir(path.join(repoDir, '.github'), { recursive: true });
    await fs.writeFile(path.join(repoDir, '.github', 'copilot-instructions.md'), '# Team\n', 'utf8');
    await fs.writeFile(path.join(repoDir, 'GEMINI.md'), '# Gemini\n', 'utf8');

    const detected = await detectEnvironment({
      cwd: repoDir,
      homeDir,
      env: { PATH: process.env.PATH },
      findBinary: async (name) => (name === 'worklog' ? '/usr/local/bin/worklog' : null),
    });

    expect(detected.git.inRepo).toBe(true);
    expect(detected.git.isTrackedHooksPath).toBe(true);
    expect(detected.worklogOnPath).toBe(true);
    expect(detected.cursor.detected).toBe(true);
    expect(detected.cursor.mcpPath).toBe(path.join(homeDir, '.cursor', 'mcp.json'));
    expect(detected.cursor.rulesPath).toBe(path.join(await fs.realpath(repoDir), '.cursor', 'rules', 'worklog.mdc'));
    expect(detected.claudeCode.detected).toBe(true);
    expect(detected.claudeCode.mcpPath).toBe(path.join(homeDir, '.claude.json'));
    expect(detected.copilot.detected).toBe(true);
    expect(detected.copilot.mcpTargets).toEqual([]);
    expect(detected.copilot.instructionsPath).toBe(
      path.join(await fs.realpath(repoDir), '.github', 'copilot-instructions.md'),
    );
    expect(detected.gemini.detected).toBe(true);
    expect(detected.gemini.instructionsPath).toBe(path.join(await fs.realpath(repoDir), 'GEMINI.md'));
  });

  it('detects VS Code Stable & Insiders Copilot extensions without `code` on PATH across platforms', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    await fs.mkdir(path.join(homeDir, '.gemini'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.vscode', 'extensions', 'github.copilot-1.0.0'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.vscode-insiders', 'extensions', 'github.copilot-chat-0.25.0'), { recursive: true });
    const noBinaries = async (): Promise<null> => null;

    const darwin = await detectEnvironment({
      cwd: repoDir,
      homeDir,
      env: { PATH: '' },
      platform: 'darwin',
      findBinary: noBinaries,
    });
    expect(darwin.copilot.detected).toBe(true);
    expect(darwin.copilot.mcpTargets).toEqual([
      {
        label: 'VS Code Copilot MCP (~/Library/Application Support/Code/User/mcp.json)',
        path: path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json'),
      },
      {
        label: 'VS Code Insiders Copilot MCP (~/Library/Application Support/Code - Insiders/User/mcp.json)',
        path: path.join(homeDir, 'Library', 'Application Support', 'Code - Insiders', 'User', 'mcp.json'),
      },
    ]);
    expect(darwin.gemini.detected).toBe(true);
    expect(darwin.gemini.instructionsPath).toBe(path.join(homeDir, '.gemini', 'GEMINI.md'));

    const xdgDir = path.join(root, 'xdg-config');
    const linux = await detectEnvironment({
      cwd: repoDir,
      homeDir,
      env: { PATH: '', XDG_CONFIG_HOME: xdgDir },
      platform: 'linux',
      findBinary: noBinaries,
    });
    expect(linux.copilot.mcpTargets[0]?.path).toBe(path.join(xdgDir, 'Code', 'User', 'mcp.json'));
    expect(linux.copilot.mcpTargets[1]?.path).toBe(path.join(xdgDir, 'Code - Insiders', 'User', 'mcp.json'));

    const linuxTilde = await detectEnvironment({
      cwd: repoDir,
      homeDir,
      env: { PATH: '', XDG_CONFIG_HOME: '~/.custom-config' },
      platform: 'linux',
      findBinary: noBinaries,
    });
    expect(linuxTilde.copilot.mcpTargets[0]?.path).toBe(path.join(homeDir, '.custom-config', 'Code', 'User', 'mcp.json'));

    const appDataDir = path.join(root, 'roaming');
    const win32 = await detectEnvironment({
      cwd: repoDir,
      homeDir,
      env: { PATH: '', APPDATA: appDataDir },
      platform: 'win32',
      findBinary: noBinaries,
    });
    expect(win32.copilot.mcpTargets[0]).toEqual({
      label: 'VS Code Copilot MCP (%APPDATA%\\Code\\User\\mcp.json)',
      path: path.join(appDataDir, 'Code', 'User', 'mcp.json'),
    });

    const win32Fallback = await detectEnvironment({
      cwd: repoDir,
      homeDir,
      env: { PATH: '' },
      platform: 'win32',
      findBinary: noBinaries,
    });
    expect(win32Fallback.copilot.mcpTargets[0]).toEqual({
      label: 'VS Code Copilot MCP (~/AppData/Roaming/Code/User/mcp.json)',
      path: path.join(homeDir, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json'),
    });

    // Outside a Git repo, VS Code Copilot wires user MCP without inventing a repo instructionsPath.
    const nonRepo = path.join(root, 'scratch');
    await fs.mkdir(nonRepo);
    const outsideRepo = await detectEnvironment({
      cwd: nonRepo,
      homeDir,
      env: { PATH: '' },
      platform: 'linux',
      findBinary: noBinaries,
    });
    expect(outsideRepo.copilot.detected).toBe(true);
    expect(outsideRepo.copilot.instructionsPath).toBeUndefined();
    expect(outsideRepo.copilot.mcpTargets).toHaveLength(2);
  });

  it('finds an executable on PATH via defaultFindBinary', async () => {
    const binDir = await makeTempDir();
    const binPath = path.join(binDir, 'worklog');
    await fs.writeFile(binPath, '#!/bin/sh\necho ok\n', 'utf8');
    await fs.chmod(binPath, 0o755);

    const found = await defaultFindBinary('worklog', { PATH: binDir });
    expect(found).toBe(binPath);
    expect(await defaultFindBinary('nonexistent-tool-xyz', { PATH: binDir })).toBeNull();
  });
});
