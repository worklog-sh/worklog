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
    expect(detected.copilot.instructionsPath).toBe(
      path.join(await fs.realpath(repoDir), '.github', 'copilot-instructions.md'),
    );
    expect(detected.gemini.detected).toBe(true);
    expect(detected.gemini.instructionsPath).toBe(path.join(await fs.realpath(repoDir), 'GEMINI.md'));
  });

  it('detects Gemini global fallback and VS Code Copilot extension', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    await fs.mkdir(path.join(homeDir, '.gemini'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.vscode', 'extensions', 'github.copilot-1.0.0'), { recursive: true });

    const detected = await detectEnvironment({
      cwd: repoDir,
      homeDir,
      env: { PATH: process.env.PATH },
      findBinary: async (name) => (name === 'code' ? '/usr/bin/code' : null),
    });

    expect(detected.copilot.detected).toBe(true);
    expect(detected.gemini.detected).toBe(true);
    expect(detected.gemini.instructionsPath).toBe(path.join(homeDir, '.gemini', 'GEMINI.md'));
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
