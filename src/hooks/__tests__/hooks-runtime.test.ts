import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installHooks } from '../index.js';

const tempDirs: string[] = [];

const prependPath = (dir: string): string => {
  return `${dir}${path.delimiter}${process.env.PATH ?? ''}`;
};

const pathWithoutWorklog = (): string => {
  return (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter((entry) => entry !== '' && !existsSync(path.join(entry, 'worklog')) && !existsSync(path.join(entry, 'worklog.cmd')))
    .join(path.delimiter);
};

const runHookDirect = (hookPath: string, cwd: string, env: NodeJS.ProcessEnv): string => {
  if (process.platform === 'win32') {
    return execFileSync('sh', [hookPath], { cwd, env, encoding: 'utf8' });
  }
  return execFileSync(hookPath, [], { cwd, env, encoding: 'utf8' });
};

const makeTempDir = async (prefix: string): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const git = (cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv): string => {
  return execFileSync('git', [...args], {
    cwd,
    env: env ?? process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
};

const createStubWorklog = async (
  behavior: 'record' | 'fail',
): Promise<{ readonly binDir: string; readonly logFile: string }> => {
  const binDir = await makeTempDir('worklog-stub-bin-');
  const logFile = path.join(binDir, 'calls.log');
  const script = behavior === 'record'
    ? `#!/bin/sh\nprintf '%s\\n' "$@" >> "${logFile}"\nprintf '%s\\n' '---' >> "${logFile}"\n`
    : '#!/bin/sh\necho "db locked" >&2\nexit 1\n';
  const binPath = path.join(binDir, 'worklog');
  await fs.writeFile(binPath, script, { mode: 0o755 });
  return { binDir, logFile };
};

const readCalls = async (logFile: string): Promise<string[][]> => {
  try {
    const raw = await fs.readFile(logFile, 'utf8');
    return raw
      .split('---\n')
      .map((chunk) => chunk.trim())
      .filter((chunk) => chunk !== '')
      .map((chunk) => chunk.split('\n'));
  } catch {
    return [];
  }
};

const initRepoWithHook = async (): Promise<{
  readonly repo: string;
  readonly hookPath: string;
  readonly postMergePath: string;
}> => {
  const repo = await makeTempDir('worklog-hook-rt-');
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.name', 'Test User']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  const installed = await installHooks(repo);
  const hookPath = installed.results.find((entry) => entry.hook === 'post-commit')?.path ?? '';
  const postMergePath = installed.results.find((entry) => entry.hook === 'post-merge')?.path ?? '';
  return { repo, hookPath, postMergePath };
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

describe('post-commit hook runtime', () => {
  it('logs regular commits and squash PR merges with --source git and --branch', async () => {
    const { repo } = await initRepoWithHook();
    const { binDir, logFile } = await createStubWorklog('record');
    const env = {
      ...process.env,
      PATH: prependPath(binDir),
      WORKLOG_HOOK_SYNC: '1',
    };

    await fs.writeFile(path.join(repo, 'a.txt'), 'hello\n', 'utf8');
    git(repo, ['add', 'a.txt'], env);
    git(repo, ['commit', '-m', 'feat: add parser'], env);
    const sha1 = git(repo, ['rev-parse', '--short', 'HEAD'], env);

    git(repo, ['checkout', '-b', 'feat/auth'], env);
    await fs.writeFile(path.join(repo, 'b.txt'), 'auth\n', 'utf8');
    git(repo, ['add', 'b.txt'], env);
    git(repo, ['commit', '-m', 'feat: ship oauth (#42)'], env);
    const sha2 = git(repo, ['rev-parse', '--short', 'HEAD'], env);

    const calls = await readCalls(logFile);
    expect(calls).toEqual([
      ['add', '--source', 'git', '--branch', 'main', '--', `Committed: feat: add parser (${sha1})`],
      ['add', '--source', 'git', '--branch', 'feat/auth', '--', `Merged: feat: ship oauth (#42) (${sha2})`],
    ]);
  });

  it('classifies true 2-parent merge commits as Merged', async () => {
    const { repo } = await initRepoWithHook();
    const { binDir, logFile } = await createStubWorklog('record');
    const env = {
      ...process.env,
      PATH: prependPath(binDir),
      WORKLOG_HOOK_SYNC: '1',
    };

    await fs.writeFile(path.join(repo, 'base.txt'), 'base\n', 'utf8');
    git(repo, ['add', 'base.txt'], env);
    git(repo, ['commit', '-m', 'chore: base'], env);

    git(repo, ['checkout', '-b', 'topic'], env);
    await fs.writeFile(path.join(repo, 'topic.txt'), 'topic\n', 'utf8');
    git(repo, ['add', 'topic.txt'], env);
    git(repo, ['commit', '-m', 'feat: topic work'], env);

    git(repo, ['checkout', 'main'], env);
    git(repo, ['merge', '--no-ff', '--no-commit', 'topic'], env);
    git(repo, ['commit', '-m', 'Integrate topic'], env);
    const mergeSha = git(repo, ['rev-parse', '--short', 'HEAD'], env);

    const calls = await readCalls(logFile);
    const lastCall = calls[calls.length - 1];
    expect(lastCall).toEqual([
      'add',
      '--source',
      'git',
      '--branch',
      'main',
      '--',
      `Merged: Integrate topic (${mergeSha})`,
    ]);
  });

  it('skips logging when WORKLOG_SKIP_HOOKS=1 or rebase is in progress', async () => {
    const { repo } = await initRepoWithHook();
    const { binDir, logFile } = await createStubWorklog('record');
    const baseEnv = {
      ...process.env,
      PATH: prependPath(binDir),
      WORKLOG_HOOK_SYNC: '1',
    };

    await fs.writeFile(path.join(repo, 'skip.txt'), '1\n', 'utf8');
    git(repo, ['add', 'skip.txt'], baseEnv);
    git(repo, ['commit', '-m', 'skip via env'], { ...baseEnv, WORKLOG_SKIP_HOOKS: '1' });

    const rebaseDir = path.join(repo, '.git', 'rebase-merge');
    await fs.mkdir(rebaseDir, { recursive: true });
    await fs.writeFile(path.join(repo, 'rebase.txt'), '2\n', 'utf8');
    git(repo, ['add', 'rebase.txt'], baseEnv);
    git(repo, ['commit', '-m', 'skip during rebase'], baseEnv);
    await fs.rm(rebaseDir, { recursive: true, force: true });

    const applyDir = path.join(repo, '.git', 'rebase-apply');
    await fs.mkdir(applyDir, { recursive: true });
    await fs.writeFile(path.join(repo, 'apply.txt'), '3\n', 'utf8');
    git(repo, ['add', 'apply.txt'], baseEnv);
    git(repo, ['commit', '-m', 'skip during git am'], baseEnv);
    await fs.rm(applyDir, { recursive: true, force: true });

    expect(await readCalls(logFile)).toEqual([]);
  });

  it('exits 0 silently when worklog is missing from PATH or exits non-zero', async () => {
    const { repo, hookPath } = await initRepoWithHook();

    await fs.writeFile(path.join(repo, 'missing.txt'), '1\n', 'utf8');
    git(repo, ['add', 'missing.txt']);
    expect(() => {
      git(repo, ['commit', '-m', 'commit without worklog'], {
        ...process.env,
        PATH: pathWithoutWorklog(),
        WORKLOG_HOOK_SYNC: '1',
      });
    }).not.toThrow();

    const { binDir: failBin } = await createStubWorklog('fail');
    await fs.writeFile(path.join(repo, 'failing.txt'), '2\n', 'utf8');
    git(repo, ['add', 'failing.txt']);
    expect(() => {
      git(repo, ['commit', '-m', 'commit with failing worklog'], {
        ...process.env,
        PATH: prependPath(failBin),
        WORKLOG_HOOK_SYNC: '1',
      });
    }).not.toThrow();

    const output = runHookDirect(hookPath, repo, {
      ...process.env,
      PATH: prependPath(failBin),
      WORKLOG_HOOK_SYNC: '1',
    });
    expect(output).toBe('');
  });

  it('completes in under 200ms in default backgrounded mode', async () => {
    const { repo, hookPath } = await initRepoWithHook();
    const { binDir } = await createStubWorklog('record');

    await fs.writeFile(path.join(repo, 'fast.txt'), 'fast\n', 'utf8');
    git(repo, ['add', 'fast.txt']);
    git(repo, ['commit', '-m', 'perf: baseline'], { ...process.env, WORKLOG_SKIP_HOOKS: '1' });

    const start = performance.now();
    runHookDirect(hookPath, repo, { ...process.env, PATH: prependPath(binDir) });
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(200);
  });
});

describe('post-merge hook runtime', () => {
  it('captures clean git merge --no-ff merges with --source git and --branch', async () => {
    const { repo } = await initRepoWithHook();
    const { binDir, logFile } = await createStubWorklog('record');
    const env = {
      ...process.env,
      PATH: prependPath(binDir),
      WORKLOG_HOOK_SYNC: '1',
    };

    await fs.writeFile(path.join(repo, 'base.txt'), 'base\n', 'utf8');
    git(repo, ['add', 'base.txt'], env);
    git(repo, ['commit', '-m', 'chore: base'], env);

    git(repo, ['checkout', '-b', 'feat/merge-me'], env);
    await fs.writeFile(path.join(repo, 'feature.txt'), 'feature\n', 'utf8');
    git(repo, ['add', 'feature.txt'], env);
    git(repo, ['commit', '-m', 'feat: mergeable change'], env);

    git(repo, ['checkout', 'main'], env);
    git(repo, ['merge', '--no-ff', 'feat/merge-me', '-m', 'Merge branch feat/merge-me'], env);
    const mergeSha = git(repo, ['rev-parse', '--short', 'HEAD'], env);

    const calls = await readCalls(logFile);
    expect(calls[calls.length - 1]).toEqual([
      'add',
      '--source',
      'git',
      '--branch',
      'main',
      '--',
      `Merged: Merge branch feat/merge-me (${mergeSha})`,
    ]);
  });

  it('skips squash merges ($1=1) so HEAD is not logged before commit', async () => {
    const { repo } = await initRepoWithHook();
    const { binDir, logFile } = await createStubWorklog('record');
    const env = {
      ...process.env,
      PATH: prependPath(binDir),
      WORKLOG_HOOK_SYNC: '1',
    };

    await fs.writeFile(path.join(repo, 'base.txt'), 'base\n', 'utf8');
    git(repo, ['add', 'base.txt'], { ...env, WORKLOG_SKIP_HOOKS: '1' });
    git(repo, ['commit', '-m', 'chore: base'], { ...env, WORKLOG_SKIP_HOOKS: '1' });

    git(repo, ['checkout', '-b', 'feat/squash-me'], env);
    await fs.writeFile(path.join(repo, 'squash.txt'), 'squash\n', 'utf8');
    git(repo, ['add', 'squash.txt'], { ...env, WORKLOG_SKIP_HOOKS: '1' });
    git(repo, ['commit', '-m', 'feat: squash work'], { ...env, WORKLOG_SKIP_HOOKS: '1' });

    git(repo, ['checkout', 'main'], env);
    git(repo, ['merge', '--squash', 'feat/squash-me'], env);

    expect(await readCalls(logFile)).toEqual([]);
  });

  it('respects WORKLOG_SKIP_HOOKS=1, exits 0 silently on failure, and finishes under 200ms', async () => {
    const { repo, postMergePath } = await initRepoWithHook();
    const { binDir, logFile } = await createStubWorklog('record');
    const { binDir: failBin } = await createStubWorklog('fail');

    await fs.writeFile(path.join(repo, 'base.txt'), 'base\n', 'utf8');
    git(repo, ['add', 'base.txt']);
    git(repo, ['commit', '-m', 'chore: base'], { ...process.env, WORKLOG_SKIP_HOOKS: '1' });

    runHookDirect(postMergePath, repo, {
      ...process.env,
      PATH: prependPath(binDir),
      WORKLOG_HOOK_SYNC: '1',
      WORKLOG_SKIP_HOOKS: '1',
    });
    expect(await readCalls(logFile)).toEqual([]);

    const output = runHookDirect(postMergePath, repo, {
      ...process.env,
      PATH: prependPath(failBin),
      WORKLOG_HOOK_SYNC: '1',
    });
    expect(output).toBe('');

    const start = performance.now();
    runHookDirect(postMergePath, repo, { ...process.env, PATH: prependPath(binDir) });
    expect(performance.now() - start).toBeLessThan(200);
  });
});
