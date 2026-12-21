import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { formatBranchDriftHint } from '../commands/add.js';
import { createHarness } from './harness.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BIN = path.join(REPO_ROOT, 'dist', 'bin.js');
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*m/;

const tempDirs: string[] = [];

const makeTempDir = (prefix = 'worklog-cli-drift-'): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const git = (cwd: string, args: readonly string[]): string => {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
};

const commitFile = (repo: string, filename: string, content: string, message: string): void => {
  fs.writeFileSync(path.join(repo, filename), content, 'utf8');
  git(repo, ['add', filename]);
  git(repo, ['commit', '-m', message]);
};

const initGitRepo = (defaultBranch = 'main'): string => {
  const repo = makeTempDir('worklog-cli-drift-repo-');
  git(repo, ['init', '-b', defaultBranch]);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test User']);
  commitFile(repo, 'README.md', '# demo\n', 'initial commit');
  return repo;
};

const runBin = (
  args: readonly string[],
  cwd: string,
  homeDir: string,
  envOverrides: Record<string, string | undefined> = {},
) => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    WORKLOG_DB_PATH: path.join(homeDir, 'log.db'),
    WORKLOG_NO_TELEMETRY: '1',
    NO_UPDATE_NOTIFIER: '1',
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
  };
  for (const key of ['CI', 'NO_COLOR', 'FORCE_COLOR', 'WORKLOG_SOURCE', 'WORKLOG_CONFIG', 'DO_NOT_TRACK']) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  const started = performance.now();
  const res = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    input: '',
    timeout: 10_000,
  });
  return {
    code: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    elapsedMs: performance.now() - started,
  };
};

beforeAll(() => {
  execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'],
    { cwd: REPO_ROOT, stdio: 'inherit' },
  );
}, 120_000);

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe('wl add local branch-drift hint', () => {
  it('prints a one-line hint on squash-merge drift and deduplicates on the second write', async () => {
    const repo = initGitRepo();
    const { run, storage } = createHarness();

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');
    const started = await run(['start', 'Feature A', '--note', 'Implementing A'], { cwd: repo });
    expect(started.code).toBe(0);

    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--squash', 'feature-a']);
    git(repo, ['commit', '-m', 'feat: a (#1)']);
    git(repo, ['checkout', '-b', 'fix-b', 'main']);

    // First write on fix-b fires the hint once and saves normally.
    const first = await run(['add', 'Starting fix B'], { cwd: repo });
    expect(first.code).toBe(0);
    expect(first.stderr).toBe('');
    const lines = first.stdout.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Logged checkpoint: Starting fix B');
    expect(lines[1]).toBe('Hint: branch "fix-b" is new to thread "Feature A". New task? Run: wl start "<title>"');
    expect(first.stdout).not.toMatch(ANSI_ESCAPE_RE);

    // Second write on fix-b is silent (once per branch per thread).
    const second = await run(['Continuing fix B'], { cwd: repo });
    expect(second.code).toBe(0);
    expect(second.stdout.split('\n')).toHaveLength(1);
    expect(second.stdout).not.toContain('Hint:');

    const checkpoints = await storage.listCheckpoints({ order: 'asc' });
    expect(checkpoints.map((cp) => [cp.summary, cp.branch])).toEqual([
      ['Implementing A', 'feature-a'],
      ['Starting fix B', 'fix-b'],
      ['Continuing fix B', 'fix-b'],
    ]);
  });

  it('prints a hint after a regular --no-ff merge and after deleting the previous branch', async () => {
    // Regular merge (--no-ff).
    const mergedRepo = initGitRepo();
    const h1 = createHarness();
    git(mergedRepo, ['checkout', '-b', 'feature-a']);
    commitFile(mergedRepo, 'a.txt', 'a\n', 'feat: a');
    expect((await h1.run(['start', 'Regular merge task'], { cwd: mergedRepo })).code).toBe(0);

    git(mergedRepo, ['checkout', 'main']);
    git(mergedRepo, ['merge', '--no-ff', 'feature-a', '-m', 'Merge feature-a']);
    git(mergedRepo, ['checkout', '-b', 'fix-b', 'main']);

    const mergedAdd = await h1.run(['Starting fix B'], { cwd: mergedRepo });
    expect(mergedAdd.code).toBe(0);
    expect(mergedAdd.stdout).toContain('Hint: branch "fix-b" is new to thread "Regular merge task". New task? Run: wl start "<title>"');

    // Deleted previous branch.
    const deletedRepo = initGitRepo();
    const h2 = createHarness();
    git(deletedRepo, ['checkout', '-b', 'feature-a']);
    commitFile(deletedRepo, 'a.txt', 'a\n', 'feat: a');
    expect((await h2.run(['add', 'Working on A'], { cwd: deletedRepo })).code).toBe(0);

    git(deletedRepo, ['checkout', 'main']);
    git(deletedRepo, ['merge', '--no-ff', 'feature-a', '-m', 'Merge feature-a']);
    git(deletedRepo, ['branch', '-d', 'feature-a']);
    git(deletedRepo, ['checkout', '-b', 'fix-b', 'main']);

    const deletedAdd = await h2.run(['add', 'Starting fix B'], { cwd: deletedRepo });
    expect(deletedAdd.code).toBe(0);
    expect(deletedAdd.stdout).toContain('Hint: branch "fix-b" is new to thread "Working on A". New task? Run: wl start "<title>"');
  });

  it('stays silent on stacked / CI-fix branches, base branch switches, completions, explicit overrides, hooks, detached HEAD, and non-Git dirs', async () => {
    const repo = initGitRepo();
    const { run } = createHarness();

    // Auto-created brand-new thread never hints.
    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');
    const created = await run(['add', 'Started A'], { cwd: repo });
    expect(created.code).toBe(0);
    expect(created.stdout).not.toContain('Hint:');

    // Stacked / CI-fix branch cut directly from unmerged feature-a.
    git(repo, ['checkout', '-b', 'feature-a-fix']);
    commitFile(repo, 'fix.txt', 'fix\n', 'fix: ci');
    const stacked = await run(['add', 'Fixing CI'], { cwd: repo });
    expect(stacked.code).toBe(0);
    expect(stacked.stdout).not.toContain('Hint:');

    // Switch to base branch (main).
    git(repo, ['checkout', 'main']);
    const onBase = await run(['add', 'Checked main'], { cwd: repo });
    expect(onBase.code).toBe(0);
    expect(onBase.stdout).not.toContain('Hint:');

    // Squash-merge feature-a into main and cut fresh fix-b.
    git(repo, ['merge', '--squash', 'feature-a']);
    git(repo, ['commit', '-m', 'squash A']);
    git(repo, ['checkout', '-b', 'fix-b', 'main']);

    // Explicit --branch override stays silent.
    const explicitBranch = await run(['add', 'Manual branch', '--branch', 'custom-branch'], { cwd: repo });
    expect(explicitBranch.code).toBe(0);
    expect(explicitBranch.stdout).not.toContain('Hint:');

    // WORKLOG_SOURCE=git-hook stays silent.
    const hookEnv = await run(['add', 'Hook note'], { cwd: repo, env: { WORKLOG_SOURCE: 'git-hook' } });
    expect(hookEnv.code).toBe(0);
    expect(hookEnv.stdout).not.toContain('Hint:');

    // --source git stays silent.
    const sourceGit = await run(['add', 'Git source note', '--source', 'git'], { cwd: repo });
    expect(sourceGit.code).toBe(0);
    expect(sourceGit.stdout).not.toContain('Hint:');

    // Completion write (--status completed) stays silent.
    git(repo, ['checkout', '-b', 'fix-c', 'main']);
    const completed = await run(['add', 'Closing out', '--status', 'completed'], { cwd: repo });
    expect(completed.code).toBe(0);
    expect(completed.stdout).not.toContain('Hint:');

    // Detached HEAD succeeds cleanly with no hint.
    const headSha = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['checkout', '--detach', headSha]);
    const detached = await run(['add', 'Detached note'], { cwd: repo });
    expect(detached.code).toBe(0);
    expect(detached.stdout).not.toContain('Hint:');

    // Non-Git directory succeeds cleanly with no hint.
    const plainDir = makeTempDir('worklog-cli-plain-');
    const outside1 = await run(['add', 'Note 1'], { cwd: plainDir });
    const outside2 = await run(['add', 'Note 2'], { cwd: plainDir });
    expect(outside1.code).toBe(0);
    expect(outside2.code).toBe(0);
    expect(outside2.stdout).not.toContain('Hint:');
  });

  it('stays silent when a thread starts on main and then cuts its first feature branch', async () => {
    const repo = initGitRepo();
    const { run } = createHarness();

    expect((await run(['start', 'Add OAuth'], { cwd: repo })).code).toBe(0);
    git(repo, ['checkout', '-b', 'feat/oauth', 'main']);
    commitFile(repo, 'oauth.txt', 'oauth\n', 'feat: oauth');

    const firstFeatureAdd = await run(['add', 'Added OAuth callback'], { cwd: repo });
    expect(firstFeatureAdd.code).toBe(0);
    expect(firstFeatureAdd.stdout).not.toContain('Hint:');
  });

  it('supports --json and --jsonl with optional branchHint only on drift and rejects combining both', async () => {
    const repo = initGitRepo();
    const { run } = createHarness();

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');
    const created = await run(['add', 'Started A', '--json'], { cwd: repo });
    expect(created.code).toBe(0);
    expect(created.stderr).toBe('');
    expect(created.stdout).not.toMatch(ANSI_ESCAPE_RE);
    const createdObj = JSON.parse(created.stdout) as Record<string, unknown>;
    expect(createdObj.threadCreated).toBe(true);
    expect('branchHint' in createdObj).toBe(false);

    // Squash-merge and cut fix-b -> --json includes branchHint, zero ANSI, empty stderr.
    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--squash', 'feature-a']);
    git(repo, ['commit', '-m', 'squash A']);
    git(repo, ['checkout', '-b', 'fix-b', 'main']);

    const driftedJson = await run(['add', 'Starting fix B', '--json', '--color'], {
      cwd: repo,
      isStdoutTTY: true,
      env: { FORCE_COLOR: '1' },
    });
    expect(driftedJson.code).toBe(0);
    expect(driftedJson.stderr).toBe('');
    expect(driftedJson.stdout).not.toMatch(ANSI_ESCAPE_RE);
    const driftedObj = JSON.parse(driftedJson.stdout) as Record<string, unknown>;
    expect(driftedObj.branchHint).toBe(
      'Hint: branch "fix-b" is new to thread "Started A". New task? Run: wl start "<title>"',
    );

    // Second write on fix-b -> branchHint omitted completely.
    const repeatJson = await run(['add', 'Second on fix B', '--json'], { cwd: repo });
    expect(repeatJson.code).toBe(0);
    expect(repeatJson.stderr).toBe('');
    const repeatObj = JSON.parse(repeatJson.stdout) as Record<string, unknown>;
    expect('branchHint' in repeatObj).toBe(false);

    // Fresh fix-c -> --jsonl emits single-line JSON with branchHint.
    git(repo, ['checkout', '-b', 'fix-c', 'main']);
    const driftedJsonl = await run(['add', 'Starting fix C', '--jsonl'], { cwd: repo });
    expect(driftedJsonl.code).toBe(0);
    expect(driftedJsonl.stderr).toBe('');
    expect(driftedJsonl.stdout.split('\n')).toHaveLength(1);
    const jsonlObj = JSON.parse(driftedJsonl.stdout) as Record<string, unknown>;
    expect(jsonlObj.branchHint).toBe(
      'Hint: branch "fix-c" is new to thread "Started A". New task? Run: wl start "<title>"',
    );

    // Combining --json and --jsonl fails with usage exit code 2.
    const both = await run(['add', 'Invalid', '--json', '--jsonl'], { cwd: repo });
    expect(both.code).toBe(2);
    expect(both.stderr).toContain('Use either --json or --jsonl, not both.');
  });

  it('styles the hint on interactive TTYs and emits ANSI-free plain text when suppressed', async () => {
    const repo = initGitRepo();
    const { run } = createHarness();

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');
    await run(['start', 'Styled task', '--note', 'Init'], { cwd: repo });

    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--squash', 'feature-a']);
    git(repo, ['commit', '-m', 'squash']);

    // Interactive TTY gets subtle ANSI styling (yellow Hint: + dim body).
    git(repo, ['checkout', '-b', 'fix-tty', 'main']);
    const styled = await run(['add', 'TTY note'], {
      cwd: repo,
      isStdoutTTY: true,
      env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color' },
    });
    expect(styled.code).toBe(0);
    const styledLines = styled.stdout.split('\n');
    expect(styledLines).toHaveLength(2);
    expect(styledLines[1]).toMatch(ANSI_ESCAPE_RE);
    expect(styledLines[1]).toContain('Hint:');
    expect(styledLines[1]).toContain('fix-tty');

    // NO_COLOR=1, CI=true, --no-color, and --plain suppress all ANSI escapes.
    for (const [branch, args, env] of [
      ['fix-nocolor', ['add', 'No color'], { NO_COLOR: '1', FORCE_COLOR: '1' }],
      ['fix-ci', ['add', 'CI run'], { CI: 'true' }],
      ['fix-flag', ['add', 'Flag off', '--no-color'], { FORCE_COLOR: '1' }],
      ['fix-plain', ['add', 'Plain mode', '--plain'], { FORCE_COLOR: '1' }],
    ] as const) {
      git(repo, ['checkout', '-b', branch, 'main']);
      const res = await run([...args], { cwd: repo, isStdoutTTY: true, env: { ...env } });
      expect(res.code).toBe(0);
      expect(res.stdout).not.toMatch(ANSI_ESCAPE_RE);
      expect(res.stdout).toContain(`Hint: branch "${branch}" is new to thread "Styled task". New task? Run: wl start "<title>"`);
    }
  });

  it('collapses newlines in thread title and falls back to short threadId when title is blank', () => {
    expect(formatBranchDriftHint('fix-b', { id: '12345678-aaaa', title: 'Line 1\nLine 2' }))
      .toBe('Hint: branch "fix-b" is new to thread "Line 1 Line 2". New task? Run: wl start "<title>"');
    expect(formatBranchDriftHint('fix-b', { id: '12345678-aaaa', title: '   ' }))
      .toBe('Hint: branch "fix-b" is new to thread "12345678". New task? Run: wl start "<title>"');
  });

  it('keeps compiled dist/bin.js wl add ANSI-free when piped/NO_COLOR/CI/--json and under 1s', () => {
    const repo = initGitRepo();
    const homeDir = makeTempDir('worklog-cli-drift-home-');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');
    expect(runBin(['start', 'Subprocess task', '--note', 'Init'], repo, homeDir).code).toBe(0);

    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--squash', 'feature-a']);
    git(repo, ['commit', '-m', 'squash']);

    // Piped plain text hint.
    git(repo, ['checkout', '-b', 'fix-piped', 'main']);
    const piped = runBin(['add', 'Piped drift'], repo, homeDir);
    expect(piped.code).toBe(0);
    expect(piped.stderr).toBe('');
    expect(piped.stdout).not.toMatch(ANSI_ESCAPE_RE);
    expect(piped.stdout).toContain('Hint: branch "fix-piped" is new to thread "Subprocess task". New task? Run: wl start "<title>"');
    expect(piped.elapsedMs).toBeLessThan(1_000);

    // NO_COLOR=1 and CI=true with FORCE_COLOR=1.
    git(repo, ['checkout', '-b', 'fix-nocolor-bin', 'main']);
    const noColor = runBin(['add', 'No color bin'], repo, homeDir, { NO_COLOR: '1', FORCE_COLOR: '1' });
    expect(noColor.code).toBe(0);
    expect(noColor.stdout).not.toMatch(ANSI_ESCAPE_RE);
    expect(noColor.stdout).toContain('Hint: branch "fix-nocolor-bin"');

    git(repo, ['checkout', '-b', 'fix-ci-bin', 'main']);
    const ci = runBin(['add', 'CI bin'], repo, homeDir, { CI: 'true' });
    expect(ci.code).toBe(0);
    expect(ci.stdout).not.toMatch(ANSI_ESCAPE_RE);
    expect(ci.stdout).toContain('Hint: branch "fix-ci-bin"');

    // --json on drifted branch with FORCE_COLOR=1 and --color.
    git(repo, ['checkout', '-b', 'fix-json-bin', 'main']);
    const jsonDrifted = runBin(['add', 'JSON drift', '--json', '--color'], repo, homeDir, { FORCE_COLOR: '1' });
    expect(jsonDrifted.code).toBe(0);
    expect(jsonDrifted.stderr).toBe('');
    expect(jsonDrifted.stdout).not.toMatch(ANSI_ESCAPE_RE);
    const parsed = JSON.parse(jsonDrifted.stdout) as Record<string, unknown>;
    expect(parsed.branchHint).toBe(
      'Hint: branch "fix-json-bin" is new to thread "Subprocess task". New task? Run: wl start "<title>"',
    );
    expect(jsonDrifted.elapsedMs).toBeLessThan(1_000);
  });
});
