import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runInitCommand } from '../../src/cli/commands/init.js';
import { runCli } from '../../src/cli/router.js';
import type { CommandContext, ParsedArgs } from '../../src/cli/types.js';
import { loadConfig, openApp } from '../../src/core/index.js';
import { SKILL_END_MARKER, SKILL_START_MARKER, type WireStepResult } from '../../src/init/index.js';

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'worklog-init-e2e-'));
  tempDirs.push(dir);
  return dir;
};

const initGitRepo = (repoDir: string): void => {
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '--allow-empty', '-m', 'initial commit'], { cwd: repoDir, stdio: 'ignore' });
};

const makeContext = (
  cwd: string,
  homeDir: string,
  env: Record<string, string | undefined> = { PATH: process.env.PATH },
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx: CommandContext = {
    argv: ['init'],
    cwd,
    homeDir,
    env,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    loadConfig: (overrides) => loadConfig({ env, homeDir, cwd, overrides }),
    openApp: (config) => openApp(config),
  };
  return { ctx, stdout, stderr };
};

const parsed = (values: ParsedArgs['values']): ParsedArgs => ({ values, positionals: [] });

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('worklog init integration', () => {
  it('sets up fresh Git repo + all 5 tools, is 100% idempotent on 2nd run, and finishes under 2s', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    // Simulate all 5 tools present (including VS Code Copilot extension).
    await fs.mkdir(path.join(homeDir, '.cursor'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.claude'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.copilot'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.vscode', 'extensions', 'github.copilot-1.0.0'), { recursive: true });
    await fs.writeFile(path.join(repoDir, 'GEMINI.md'), '# Existing Gemini Rules\n', 'utf8');

    const { ctx, stdout } = makeContext(repoDir, homeDir);
    const startMs = performance.now();
    const first = await runInitCommand(ctx, parsed({ yes: true }), {
      isTty: false,
      platform: 'linux',
      findBinary: async (name) => (name === 'worklog' ? '/usr/local/bin/worklog' : null),
    });
    const elapsedMs = performance.now() - startMs;

    expect(elapsedMs).toBeLessThan(2000);
    expect(first.cancelled).toBe(false);
    expect(first.steps.every((step) => step.status === 'wired')).toBe(true);
    expect(stdout.join('\n')).toContain('Next steps:');
    expect(stdout.join('\n')).toContain('wl init --prompt');

    // Verify all expected files created and post-checkout never created.
    const rcPath = path.join(homeDir, '.worklogrc');
    const dbPath = path.join(homeDir, '.worklog', 'log.db');
    const postCommitPath = path.join(repoDir, '.git', 'hooks', 'post-commit');
    const postMergePath = path.join(repoDir, '.git', 'hooks', 'post-merge');
    const postCheckoutPath = path.join(repoDir, '.git', 'hooks', 'post-checkout');
    const cursorMcpPath = path.join(homeDir, '.cursor', 'mcp.json');
    const claudeMcpPath = path.join(homeDir, '.claude.json');
    const vsCodeMcpPath = path.join(homeDir, '.config', 'Code', 'User', 'mcp.json');
    const copilotPath = path.join(repoDir, '.github', 'copilot-instructions.md');
    const geminiPath = path.join(repoDir, 'GEMINI.md');
    const cursorRulePath = path.join(repoDir, '.cursor', 'rules', 'worklog.mdc');
    const copilotCliMcpPath = path.join(homeDir, '.copilot', 'mcp-config.json');
    const copilotCliSkillPath = path.join(homeDir, '.copilot', 'skills', 'worklog', 'SKILL.md');

    const snapshotFiles = [
      rcPath,
      postCommitPath,
      postMergePath,
      cursorMcpPath,
      claudeMcpPath,
      vsCodeMcpPath,
      copilotPath,
      geminiPath,
      cursorRulePath,
      copilotCliMcpPath,
      copilotCliSkillPath,
    ];
    const beforeContents = await Promise.all(snapshotFiles.map((f) => fs.readFile(f, 'utf8')));
    await expect(fs.access(dbPath)).resolves.toBeUndefined();
    await expect(fs.access(postCheckoutPath)).rejects.toThrow();

    // Existing Gemini rules preserved alongside WorkLog marker block; VS Code MCP uses "servers".
    expect(beforeContents[5]).toContain('"servers"');
    expect(beforeContents[5]).toContain('"type": "stdio"');
    expect(beforeContents[7]).toContain('# Existing Gemini Rules');
    expect(beforeContents[7]).toContain(SKILL_START_MARKER);
    expect(beforeContents[7]).toContain(SKILL_END_MARKER);
    expect(beforeContents[8]).toContain('alwaysApply: true');
    expect(beforeContents[9]).toContain('"tools": [');
    expect(beforeContents[10]).toMatch(/^---\nname: worklog\n/);

    // Second run must be 100% idempotent with zero byte diff.
    const { ctx: ctx2 } = makeContext(repoDir, homeDir);
    const second = await runInitCommand(ctx2, parsed({ yes: true }), {
      isTty: false,
      platform: 'linux',
      findBinary: async (name) => (name === 'worklog' ? '/usr/local/bin/worklog' : null),
    });

    expect(second.steps.every((step) => step.status === 'already_configured')).toBe(true);
    const afterContents = await Promise.all(snapshotFiles.map((f) => fs.readFile(f, 'utf8')));
    expect(afterContents).toEqual(beforeContents);
  });

  it('preserves existing ~/.worklogrc, MCP servers, and custom instructions', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    const existingRc = JSON.stringify({ archiveAfterDays: 30, telemetryEnabled: false, redact: true }, null, 2);
    await fs.writeFile(path.join(homeDir, '.worklogrc'), `${existingRc}\n`, 'utf8');
    await fs.mkdir(path.join(homeDir, '.cursor'), { recursive: true });
    await fs.writeFile(
      path.join(homeDir, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { linear: { command: 'npx', args: ['linear-mcp'] } } }, null, 2),
      'utf8',
    );
    await fs.mkdir(path.join(repoDir, '.github'), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, '.github', 'copilot-instructions.md'),
      '# Team Style Guide\nNever use console.log.\n',
      'utf8',
    );

    const { ctx } = makeContext(repoDir, homeDir);
    await runInitCommand(ctx, parsed({ yes: true }), {
      isTty: false,
      findBinary: async () => null,
    });

    expect(await fs.readFile(path.join(homeDir, '.worklogrc'), 'utf8')).toBe(`${existingRc}\n`);
    const cursorMcp = JSON.parse(await fs.readFile(path.join(homeDir, '.cursor', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(cursorMcp.mcpServers.linear).toEqual({ command: 'npx', args: ['linear-mcp'] });
    expect(cursorMcp.mcpServers.worklog).toEqual({ command: 'npx', args: ['-y', '@worklog-sh/worklog', 'mcp'] });

    const copilot = await fs.readFile(path.join(repoDir, '.github', 'copilot-instructions.md'), 'utf8');
    expect(copilot).toContain('# Team Style Guide\nNever use console.log.');
    expect(copilot).toContain(SKILL_START_MARKER);
  });

  it('skips tracked .husky hooksPath with warning and leaves git status clean', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    await fs.mkdir(path.join(repoDir, '.husky'), { recursive: true });
    const originalHook = '#!/bin/sh\necho husky\n';
    await fs.writeFile(path.join(repoDir, '.husky', 'post-commit'), originalHook, 'utf8');
    execFileSync('git', ['add', '.husky/post-commit'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add husky'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: repoDir, stdio: 'ignore' });

    const { ctx } = makeContext(repoDir, homeDir);
    const result = await runInitCommand(ctx, parsed({ yes: true, 'skip-mcp': true, 'skip-skills': true }), {
      isTty: false,
      findBinary: async () => null,
    });

    const hookStep = result.steps.find((s) => s.category === 'hooks');
    expect(hookStep?.status).toBe('warning');
    expect(await fs.readFile(path.join(repoDir, '.husky', 'post-commit'), 'utf8')).toBe(originalHook);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repoDir, encoding: 'utf8' })).toBe('');
  });

  it('writes nothing on --dry-run, --prompt, or declined TTY confirmation, and supports --json', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);
    await fs.mkdir(path.join(homeDir, '.cursor'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.copilot'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.vscode', 'extensions', 'github.copilot-1.0.0'), { recursive: true });

    // --dry-run writes nothing
    const dryRunCtx = makeContext(repoDir, homeDir);
    const dryRes = await runInitCommand(dryRunCtx.ctx, parsed({ 'dry-run': true }), {
      isTty: false,
      platform: 'linux',
      findBinary: async () => null,
    });
    expect(dryRes.dryRun).toBe(true);
    await expect(fs.access(path.join(homeDir, '.worklogrc'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.worklog', 'log.db'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.cursor', 'mcp.json'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.config', 'Code', 'User', 'mcp.json'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.copilot', 'mcp-config.json'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.copilot', 'skills', 'worklog', 'SKILL.md'))).rejects.toThrow();
    await expect(fs.access(path.join(repoDir, '.github', 'copilot-instructions.md'))).rejects.toThrow();
    await expect(fs.access(path.join(repoDir, '.git', 'hooks', 'post-commit'))).rejects.toThrow();

    // --prompt --json writes nothing and emits prompt
    const promptCtx = makeContext(repoDir, homeDir);
    const promptRes = await runInitCommand(promptCtx.ctx, parsed({ prompt: true, json: true }), {
      isTty: false,
      findBinary: async () => null,
    });
    expect(promptRes.prompt).toContain('# Set Up WorkLog for This Agent');
    const parsedJson = JSON.parse(promptCtx.stdout.join('\n')) as { prompt: string };
    expect(parsedJson.prompt).toBe(promptRes.prompt);
    await expect(fs.access(path.join(homeDir, '.worklogrc'))).rejects.toThrow();

    // Declined TTY confirmation writes nothing and receives planned steps
    let receivedPlan: readonly WireStepResult[] = [];
    const ttyCtx = makeContext(repoDir, homeDir);
    const cancelledRes = await runInitCommand(ttyCtx.ctx, parsed({}), {
      isTty: true,
      promptConfirm: async (_question, plannedSteps) => {
        receivedPlan = plannedSteps;
        return false;
      },
      findBinary: async () => null,
    });
    expect(cancelledRes.cancelled).toBe(true);
    expect(receivedPlan.length).toBeGreaterThan(0);
    await expect(fs.access(path.join(homeDir, '.worklogrc'))).rejects.toThrow();

    // --json suppresses TTY confirmation even when isTty is true
    let promptCalled = false;
    const jsonTtyCtx = makeContext(repoDir, homeDir);
    await runInitCommand(jsonTtyCtx.ctx, parsed({ json: true, 'dry-run': false, 'skip-hooks': true }), {
      isTty: true,
      promptConfirm: async () => {
        promptCalled = true;
        return true;
      },
      findBinary: async () => null,
    });
    expect(promptCalled).toBe(false);
    const jsonResult = JSON.parse(jsonTtyCtx.stdout.join('\n')) as { steps: WireStepResult[] };
    expect(jsonResult.steps.find((s) => s.category === 'hooks')?.status).toBe('skipped');
    await expect(fs.access(path.join(repoDir, '.git', 'hooks', 'post-commit'))).rejects.toThrow();
  });

  it('labels repo GEMINI.md correctly when repo is inside homeDir and routes via runCli', async () => {
    const homeDir = await makeTempDir();
    const repoDir = path.join(homeDir, 'projects', 'app');
    await fs.mkdir(repoDir, { recursive: true });
    initGitRepo(repoDir);
    await fs.writeFile(path.join(repoDir, 'GEMINI.md'), '# Repo Gemini\n', 'utf8');

    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli({
      argv: ['init', '--yes', '--skip-mcp', '--skip-hooks', '--json'],
      cwd: repoDir,
      homeDir,
      env: { PATH: process.env.PATH, DO_NOT_TRACK: '1' },
      io: {
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      },
    });

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    const parsedOut = JSON.parse(stdout.join('\n')) as { steps: WireStepResult[] };
    const geminiStep = parsedOut.steps.find((s) => s.category === 'skills' && s.target.startsWith('Gemini'));
    expect(geminiStep?.target).toBe('Gemini instructions (GEMINI.md)');
    expect(geminiStep?.status).toBe('wired');
  });
});
