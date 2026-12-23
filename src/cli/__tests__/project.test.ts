import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readGitInfo, resolveProject } from '../project.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

let dir: string;

const git = (...args: string[]): void => {
  execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
};

beforeEach(() => {
  // .native expands Windows 8.3 short names (e.g. RUNNER~1) the way Git reports them.
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-git-')));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('readGitInfo', () => {
  it('reads root, origin URL, and branch', async () => {
    git('init', '-q', '-b', 'feature/x');
    git('remote', 'add', 'origin', 'https://user:pass@example.test/acme/My-Repo.git');
    const info = await readGitInfo(dir, process.env);
    expect(path.resolve(info.root ?? '')).toBe(path.resolve(dir));
    expect(info).toMatchObject({ remoteUrl: 'https://user:pass@example.test/acme/My-Repo.git', branch: 'feature/x' });
  });

  it('omits the branch on detached HEAD and the remote when missing', async () => {
    git('init', '-q');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '--allow-empty', '-m', 'x');
    git('checkout', '-q', '--detach');
    const info = await readGitInfo(dir, process.env);
    expect(info.root).toBeDefined();
    expect(info).not.toHaveProperty('branch');
    expect(info).not.toHaveProperty('remoteUrl');
  });

  it('throws instead of guessing when git times out', async () => {
    const killed = Object.assign(new Error('timed out'), { killed: true });
    const simulateTimeout = ((...args: unknown[]) => {
      (args.at(-1) as (error: Error, stdout: string, stderr: string) => void)(killed, '', '');
    }) as unknown as typeof execFile;
    vi.mocked(execFile).mockImplementationOnce(simulateTimeout).mockImplementationOnce(simulateTimeout);
    await expect(readGitInfo(dir, process.env)).rejects.toThrow('Could not read Git info in time');
  });

  it('returns {} outside a repo and when git is not installed', async () => {
    expect(await readGitInfo(dir, { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) })).toEqual({});
    expect(await readGitInfo(dir, { PATH: '', Path: '' })).toEqual({});
  });
});

describe('resolveProject', () => {
  const gitInfo = { root: '/work/my-repo', remoteUrl: 'git@example.test:acme/worklog.git', branch: 'main' };

  it('prefers --project, then Git, then defaultProject, then the folder', () => {
    expect(resolveProject({ flag: 'Flag', git: gitInfo, defaultProject: 'd', cwd: dir }))
      .toEqual({ project: 'Flag', source: 'flag' });
    expect(resolveProject({ git: gitInfo, defaultProject: 'd', cwd: dir }))
      .toEqual({ project: 'my-repo', remoteUrl: gitInfo.remoteUrl, branch: 'main', source: 'git' });
    expect(resolveProject({ git: {}, defaultProject: 'd', cwd: dir })).toEqual({ project: 'd', source: 'default' });
    expect(resolveProject({ git: {}, cwd: dir })).toEqual({ project: path.basename(dir), source: 'cwd' });
  });
});
