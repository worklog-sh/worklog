import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runInitCommand } from '../../src/cli/commands/init.js';
import { runCli } from '../../src/cli/router.js';
import type { CommandContext, ParsedArgs } from '../../src/cli/types.js';
import { loadConfig, openApp } from '../../src/core/index.js';
import { HOOK_END_MARKER, HOOK_START_MARKER } from '../../src/hooks/index.js';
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

const legacyWorklogBlock = `${HOOK_START_MARKER}\nworklog add --source git -- "Committed"\n${HOOK_END_MARKER}`;
const legacyWorklogOnlyHook = `#!/bin/sh\n\n${legacyWorklogBlock}\n`;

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
  it('sets up fresh Git repo + all 5 tools without installing Git hooks, is 100% idempotent, and finishes under 2s', async () => {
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
    expect(first.steps.some((step) => step.category === 'hooks')).toBe(false);
    expect(first.steps.every((step) => step.status === 'wired')).toBe(true);
    expect(stdout.join('\n')).toContain('Next steps:');
    expect(stdout.join('\n')).toContain('wl init --prompt');
    expect(stdout.join('\n')).not.toContain('Removed legacy WorkLog hook');

    // Verify expected files created and NO Git hooks installed.
    const rcPath = path.join(homeDir, '.worklogrc');
    const dbPath = path.join(homeDir, '.worklog', 'log.db');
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
    await expect(fs.access(path.join(repoDir, '.git', 'hooks', 'post-commit'))).rejects.toThrow();
    await expect(fs.access(path.join(repoDir, '.git', 'hooks', 'post-merge'))).rejects.toThrow();
    await expect(fs.access(path.join(repoDir, '.git', 'hooks', 'post-checkout'))).rejects.toThrow();

    // Existing Gemini rules preserved alongside WorkLog marker block; VS Code MCP uses "servers".
    expect(beforeContents[3]).toContain('"servers"');
    expect(beforeContents[3]).toContain('"type": "stdio"');
    expect(beforeContents[5]).toContain('# Existing Gemini Rules');
    expect(beforeContents[5]).toContain(SKILL_START_MARKER);
    expect(beforeContents[5]).toContain(SKILL_END_MARKER);
    expect(beforeContents[6]).toContain('alwaysApply: true');
    expect(beforeContents[7]).toContain('"tools": [');
    expect(beforeContents[8]).toMatch(/^---\nname: worklog\n/);

    // Second run must be 100% idempotent with zero byte diff.
    const { ctx: ctx2, stdout: stdout2 } = makeContext(repoDir, homeDir);
    const second = await runInitCommand(ctx2, parsed({ yes: true }), {
      isTty: false,
      platform: 'linux',
      findBinary: async (name) => (name === 'worklog' ? '/usr/local/bin/worklog' : null),
    });

    expect(second.steps.some((step) => step.category === 'hooks')).toBe(false);
    expect(second.steps.every((step) => step.status === 'already_configured')).toBe(true);
    expect(stdout2.join('\n')).not.toContain('Removed legacy WorkLog hook');
    const afterContents = await Promise.all(snapshotFiles.map((f) => fs.readFile(f, 'utf8')));
    expect(afterContents).toEqual(beforeContents);
  });

  it('auto-removes legacy WorkLog-only post-commit and post-merge hooks and is idempotent on re-run', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    const hooksDir = path.join(repoDir, '.git', 'hooks');
    await fs.mkdir(hooksDir, { recursive: true });
    const postCommitPath = path.join(hooksDir, 'post-commit');
    const postMergePath = path.join(hooksDir, 'post-merge');
    await fs.writeFile(postCommitPath, legacyWorklogOnlyHook, { mode: 0o755 });
    await fs.writeFile(postMergePath, legacyWorklogOnlyHook, { mode: 0o755 });

    const { ctx, stdout } = makeContext(repoDir, homeDir);
    const first = await runInitCommand(ctx, parsed({ yes: true, 'skip-mcp': true, 'skip-skills': true }), {
      isTty: false,
      findBinary: async () => null,
    });

    const hookSteps = first.steps.filter((s) => s.category === 'hooks');
    expect(hookSteps).toHaveLength(2);
    expect(hookSteps.every((s) => s.status === 'removed')).toBe(true);
    expect(stdout.join('\n')).toContain('Removed legacy WorkLog hook block from .git/hooks/post-commit');
    expect(stdout.join('\n')).toContain('Removed legacy WorkLog hook block from .git/hooks/post-merge');
    await expect(fs.access(postCommitPath)).rejects.toThrow();
    await expect(fs.access(postMergePath)).rejects.toThrow();

    // Re-running init is a clean idempotent no-op with no removal line printed.
    const { ctx: ctx2, stdout: stdout2 } = makeContext(repoDir, homeDir);
    const second = await runInitCommand(ctx2, parsed({ yes: true, 'skip-mcp': true, 'skip-skills': true }), {
      isTty: false,
      findBinary: async () => null,
    });

    expect(second.steps.filter((s) => s.category === 'hooks')).toEqual([]);
    expect(stdout2.join('\n')).not.toContain('Removed legacy WorkLog hook');
  });

  it('strips only the WorkLog block from mixed hooks while preserving user lines and permissions verbatim', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    const hooksDir = path.join(repoDir, '.git', 'hooks');
    await fs.mkdir(hooksDir, { recursive: true });
    const postCommitPath = path.join(hooksDir, 'post-commit');
    const mixedContent = [
      '#!/bin/sh',
      'echo "user-before"',
      '',
      legacyWorklogBlock,
      '',
      'echo "user-after"',
      '',
    ].join('\n');
    await fs.writeFile(postCommitPath, mixedContent, { mode: 0o750 });
    if (process.platform !== 'win32') {
      await fs.chmod(postCommitPath, 0o750);
    }

    const { ctx, stdout } = makeContext(repoDir, homeDir);
    const result = await runInitCommand(ctx, parsed({ yes: true, 'skip-mcp': true, 'skip-skills': true }), {
      isTty: false,
      findBinary: async () => null,
    });

    const hookSteps = result.steps.filter((s) => s.category === 'hooks');
    expect(hookSteps).toHaveLength(1);
    expect(hookSteps[0]?.status).toBe('removed');
    expect(stdout.join('\n')).toContain('Removed legacy WorkLog hook block from .git/hooks/post-commit');

    const cleaned = await fs.readFile(postCommitPath, 'utf8');
    expect(cleaned).toBe('#!/bin/sh\necho "user-before"\n\necho "user-after"\n');
    if (process.platform !== 'win32') {
      expect((await fs.stat(postCommitPath)).mode & 0o777).toBe(0o750);
    }

    // Re-running init leaves cleaned user hook untouched and prints no removal line.
    const { ctx: ctx2, stdout: stdout2 } = makeContext(repoDir, homeDir);
    const second = await runInitCommand(ctx2, parsed({ yes: true, 'skip-mcp': true, 'skip-skills': true }), {
      isTty: false,
      findBinary: async () => null,
    });
    expect(second.steps.filter((s) => s.category === 'hooks')).toEqual([]);
    expect(stdout2.join('\n')).not.toContain('Removed legacy WorkLog hook');
    expect(await fs.readFile(postCommitPath, 'utf8')).toBe(cleaned);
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

  it('warns and leaves tracked .husky hooksPath unmodified with clean git status', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);

    await fs.mkdir(path.join(repoDir, '.husky'), { recursive: true });
    const originalHook = `#!/bin/sh\necho husky\n\n${legacyWorklogBlock}\n`;
    await fs.writeFile(path.join(repoDir, '.husky', 'post-commit'), originalHook, 'utf8');
    execFileSync('git', ['add', '.husky/post-commit'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add husky'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: repoDir, stdio: 'ignore' });

    const { ctx, stdout } = makeContext(repoDir, homeDir);
    const result = await runInitCommand(ctx, parsed({ yes: true, 'skip-mcp': true, 'skip-skills': true }), {
      isTty: false,
      findBinary: async () => null,
    });

    const hookStep = result.steps.find((s) => s.category === 'hooks');
    expect(hookStep?.status).toBe('warning');
    expect(stdout.join('\n')).toContain('[warning]');
    expect(stdout.join('\n')).toContain('manually');
    expect(await fs.readFile(path.join(repoDir, '.husky', 'post-commit'), 'utf8')).toBe(originalHook);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repoDir, encoding: 'utf8' })).toBe('');
  });

  it('succeeds cleanly outside a Git repo and still wires MCP and skills where applicable', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const plainDir = path.join(root, 'scratch');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(plainDir)]);
    await fs.mkdir(path.join(homeDir, '.claude'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.gemini'), { recursive: true });

    const { ctx, stderr } = makeContext(plainDir, homeDir);
    const result = await runInitCommand(ctx, parsed({ yes: true }), {
      isTty: false,
      findBinary: async () => null,
    });

    expect(stderr).toEqual([]);
    expect(result.detected.git.inRepo).toBe(false);
    expect(result.steps.filter((s) => s.category === 'hooks')).toEqual([]);
    expect(result.steps.find((s) => s.category === 'mcp')?.status).toBe('wired');
    expect(result.steps.find((s) => s.category === 'skills')?.status).toBe('wired');
    await expect(fs.access(path.join(homeDir, '.claude.json'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(homeDir, '.gemini', 'GEMINI.md'))).resolves.toBeUndefined();
  });

  it('writes nothing on --dry-run (including legacy hook cleanup), --prompt, or declined TTY confirmation, and supports --json', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const repoDir = path.join(root, 'repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(repoDir)]);
    initGitRepo(repoDir);
    await fs.mkdir(path.join(homeDir, '.cursor'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.copilot'), { recursive: true });
    await fs.mkdir(path.join(homeDir, '.vscode', 'extensions', 'github.copilot-1.0.0'), { recursive: true });

    const legacyHookPath = path.join(repoDir, '.git', 'hooks', 'post-commit');
    await fs.mkdir(path.dirname(legacyHookPath), { recursive: true });
    await fs.writeFile(legacyHookPath, legacyWorklogOnlyHook, { mode: 0o755 });

    // --dry-run writes nothing and does not delete legacy hook
    const dryRunCtx = makeContext(repoDir, homeDir);
    const dryRes = await runInitCommand(dryRunCtx.ctx, parsed({ 'dry-run': true }), {
      isTty: false,
      platform: 'linux',
      findBinary: async () => null,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.steps.find((s) => s.category === 'hooks')?.status).toBe('removed');
    expect(await fs.readFile(legacyHookPath, 'utf8')).toBe(legacyWorklogOnlyHook);
    await expect(fs.access(path.join(homeDir, '.worklogrc'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.worklog', 'log.db'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.cursor', 'mcp.json'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.config', 'Code', 'User', 'mcp.json'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.copilot', 'mcp-config.json'))).rejects.toThrow();
    await expect(fs.access(path.join(homeDir, '.copilot', 'skills', 'worklog', 'SKILL.md'))).rejects.toThrow();
    await expect(fs.access(path.join(repoDir, '.github', 'copilot-instructions.md'))).rejects.toThrow();

    // --prompt --json writes nothing and emits prompt
    const promptCtx = makeContext(repoDir, homeDir);
    const promptRes = await runInitCommand(promptCtx.ctx, parsed({ prompt: true, json: true }), {
      isTty: false,
      findBinary: async () => null,
    });
    expect(promptRes.prompt).toContain('# Set Up WorkLog for This Agent');
    expect(promptRes.prompt).toContain('CI fixes, retries, or replacement PRs');
    expect(promptRes.prompt).toContain('status: "blocked"');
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
    expect(await fs.readFile(legacyHookPath, 'utf8')).toBe(legacyWorklogOnlyHook);

    // --json suppresses TTY confirmation even when isTty is true
    let promptCalled = false;
    const jsonTtyCtx = makeContext(repoDir, homeDir);
    await runInitCommand(jsonTtyCtx.ctx, parsed({ json: true, 'dry-run': false }), {
      isTty: true,
      promptConfirm: async () => {
        promptCalled = true;
        return true;
      },
      findBinary: async () => null,
    });
    expect(promptCalled).toBe(false);
    const jsonResult = JSON.parse(jsonTtyCtx.stdout.join('\n')) as { steps: WireStepResult[] };
    expect(jsonResult.steps.find((s) => s.category === 'hooks')?.status).toBe('removed');
    await expect(fs.access(legacyHookPath)).rejects.toThrow();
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
      argv: ['init', '--yes', '--skip-mcp', '--json'],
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

  it('reuses injected resolveHooksDir and degrades HookInstallerError to a warning without aborting init', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const customHooksDir = path.join(root, 'custom-hooks');
    const fakeRepoDir = path.join(root, 'fake-repo');
    await Promise.all([fs.mkdir(homeDir), fs.mkdir(customHooksDir), fs.mkdir(fakeRepoDir)]);
    await fs.mkdir(path.join(homeDir, '.claude'), { recursive: true });

    const hookPath = path.join(customHooksDir, 'post-commit');
    await fs.writeFile(hookPath, legacyWorklogOnlyHook, { mode: 0o755 });

    // Pre-resolved hooksDir from runtime.resolveHooksDir is used directly without spawning git.
    const { ctx } = makeContext(fakeRepoDir, homeDir);
    const cleaned = await runInitCommand(ctx, parsed({ yes: true, 'skip-skills': true }), {
      isTty: false,
      findBinary: async () => null,
      runGit: async () => ({ ok: true, stdout: fakeRepoDir }),
      resolveHooksDir: async () => ({ hooksDir: customHooksDir, isTrackedHooksPath: false }),
    });
    expect(cleaned.steps.find((s) => s.category === 'hooks')?.status).toBe('removed');
    await expect(fs.access(hookPath)).rejects.toThrow();

    // When resolveHooksDir fails in a broken repo, init emits a warning and still wires MCP.
    const { ctx: ctx2 } = makeContext(fakeRepoDir, homeDir);
    const degraded = await runInitCommand(ctx2, parsed({ yes: true, 'skip-skills': true }), {
      isTty: false,
      findBinary: async () => null,
      runGit: async () => ({ ok: true, stdout: fakeRepoDir }),
      resolveHooksDir: async () => {
        throw new Error('git unavailable');
      },
    });
    expect(degraded.steps.find((s) => s.category === 'hooks')?.status).toBe('warning');
    expect(degraded.steps.find((s) => s.category === 'mcp')?.status).toBe('already_configured');
  });

  it('auto-wires Antigravity global MCP, T3 Code MCP, and SKILL.md idempotently and respects --dry-run', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const workspaceDir = path.join(root, 'workspace');
    const t3ConfigDir = path.join(homeDir, '.t3', 'userdata', 'providers', 'antigravity', 'inst1', 'config');
    await Promise.all([
      fs.mkdir(path.join(homeDir, '.gemini', 'antigravity'), { recursive: true }),
      fs.mkdir(t3ConfigDir, { recursive: true }),
      fs.mkdir(workspaceDir, { recursive: true }),
    ]);

    const globalMcpPath = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
    const t3McpPath = path.join(t3ConfigDir, 'mcp_config.json');
    const skillPath = path.join(homeDir, '.gemini', 'config', 'skills', 'worklog', 'SKILL.md');

    // --dry-run plans Antigravity targets without writing any files.
    const dryCtx = makeContext(workspaceDir, homeDir);
    const dryRes = await runInitCommand(dryCtx.ctx, parsed({ 'dry-run': true }), {
      isTty: false,
      findBinary: async (name) => (name === 'worklog' ? '/usr/local/bin/worklog' : null),
    });
    expect(dryRes.detected.antigravity.detected).toBe(true);
    expect(dryRes.steps.some((s) => s.path === globalMcpPath && s.status === 'wired')).toBe(true);
    expect(dryRes.steps.some((s) => s.path === t3McpPath && s.status === 'wired')).toBe(true);
    expect(dryRes.steps.some((s) => s.path === skillPath && s.status === 'wired')).toBe(true);
    await expect(fs.access(globalMcpPath)).rejects.toThrow();
    await expect(fs.access(t3McpPath)).rejects.toThrow();
    await expect(fs.access(skillPath)).rejects.toThrow();

    // First real run wires both MCP configs and the Antigravity skill.
    const firstCtx = makeContext(workspaceDir, homeDir);
    const first = await runInitCommand(firstCtx.ctx, parsed({ yes: true }), {
      isTty: false,
      findBinary: async (name) => (name === 'worklog' ? '/usr/local/bin/worklog' : null),
    });
    expect(first.steps.every((s) => s.status === 'wired')).toBe(true);
    const beforeFiles = await Promise.all([
      fs.readFile(globalMcpPath, 'utf8'),
      fs.readFile(t3McpPath, 'utf8'),
      fs.readFile(skillPath, 'utf8'),
    ]);
    expect(JSON.parse(beforeFiles[0])).toEqual({ mcpServers: { worklog: { command: 'worklog', args: ['mcp'] } } });
    expect(JSON.parse(beforeFiles[1])).toEqual({ mcpServers: { worklog: { command: 'worklog', args: ['mcp'] } } });
    expect(beforeFiles[2]).toMatch(/^---\nname: worklog\n/);
    expect(beforeFiles[2]).toContain(SKILL_START_MARKER);

    // Second run is 100% idempotent with zero byte diff.
    const secondCtx = makeContext(workspaceDir, homeDir);
    const second = await runInitCommand(secondCtx.ctx, parsed({ yes: true }), {
      isTty: false,
      findBinary: async (name) => (name === 'worklog' ? '/usr/local/bin/worklog' : null),
    });
    expect(second.steps.every((s) => s.status === 'already_configured')).toBe(true);
    const afterFiles = await Promise.all([
      fs.readFile(globalMcpPath, 'utf8'),
      fs.readFile(t3McpPath, 'utf8'),
      fs.readFile(skillPath, 'utf8'),
    ]);
    expect(afterFiles).toEqual(beforeFiles);
  });
});
