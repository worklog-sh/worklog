import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOOK_END_MARKER,
  HOOK_START_MARKER,
  HookInstallerError,
  installHooks,
  resolveHooksDir,
  uninstallHooks,
} from '../index.js';

const tempDirs: string[] = [];

const makeTempDir = async (prefix: string): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const git = (cwd: string, args: readonly string[]): string => {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
};

const initRepo = async (): Promise<string> => {
  const repo = await makeTempDir('worklog-hooks-repo-');
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.name', 'Test User']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  return repo;
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('hook installer', () => {
  it('installs post-commit and post-merge into a fresh repo with executable permissions', async () => {
    const repo = await initRepo();
    const res = await installHooks(repo);

    expect(res.results.map((entry) => entry.hook)).toEqual(['post-commit', 'post-merge']);
    for (const entry of res.results) {
      expect(entry.action).toBe('created');
      const content = await fs.readFile(entry.path, 'utf8');
      const stat = await fs.stat(entry.path);
      expect(content.startsWith('#!/bin/sh\n')).toBe(true);
      expect(content).toContain(HOOK_START_MARKER);
      expect(content).toContain(HOOK_END_MARKER);
      expect(content).toContain('worklog add');
      if (process.platform !== 'win32') {
        expect(stat.mode & 0o100).toBe(0o100);
      }
    }
  });

  it('appends to an existing local hook without clobbering user code', async () => {
    const repo = await initRepo();
    const { hooksDir } = await resolveHooksDir(repo);
    const hookPath = path.join(hooksDir, 'post-commit');
    const original = '#!/bin/sh\necho "custom hook"\n';
    await fs.mkdir(hooksDir, { recursive: true });
    await fs.writeFile(hookPath, original, { mode: 0o644 });

    const res = await installHooks(repo);
    expect(res.results[0]?.action).toBe('appended');

    const updated = await fs.readFile(hookPath, 'utf8');
    const stat = await fs.stat(hookPath);
    expect(updated.startsWith(original)).toBe(true);
    expect(updated).toContain(HOOK_START_MARKER);
    expect(updated).toContain(HOOK_END_MARKER);
    if (process.platform !== 'win32') {
      expect(stat.mode & 0o100).toBe(0o100);
    }
  });

  it('is idempotent on repeated installs and updates only the marker block when template changes', async () => {
    const repo = await initRepo();
    const first = await installHooks(repo);
    expect(first.results[0]?.action).toBe('created');

    const hookPath = first.results[0]?.path ?? '';
    const afterFirst = await fs.readFile(hookPath, 'utf8');

    const second = await installHooks(repo);
    expect(second.results[0]?.action).toBe('unchanged');
    expect(await fs.readFile(hookPath, 'utf8')).toBe(afterFirst);

    const customTemplates = await makeTempDir('worklog-tpl-');
    await fs.writeFile(path.join(customTemplates, 'post-commit'), '#!/bin/sh\necho "v2"\n', 'utf8');
    await fs.writeFile(path.join(customTemplates, 'post-merge'), '#!/bin/sh\necho "merge-v2"\n', 'utf8');

    const third = await installHooks(repo, { templatesDir: customTemplates });
    expect(third.results[0]?.action).toBe('updated');
    expect(third.results[1]?.action).toBe('updated');
    const afterThird = await fs.readFile(hookPath, 'utf8');
    expect(afterThird).toContain('echo "v2"');
    expect(afterThird.split(HOOK_START_MARKER)).toHaveLength(2);
  });

  it('uninstalls cleanly: deletes WorkLog-only hook and preserves custom hook code', async () => {
    const repo = await initRepo();
    const installed = await installHooks(repo);
    const hookPath = installed.results[0]?.path ?? '';

    const removedSolo = await uninstallHooks(repo);
    expect(removedSolo.results[0]?.action).toBe('deleted');
    await expect(fs.access(hookPath)).rejects.toThrow();

    const customBody = '#!/bin/sh\necho "keep me"\n';
    await fs.writeFile(hookPath, customBody, { mode: 0o755 });
    await installHooks(repo);

    const removedMixed = await uninstallHooks(repo);
    expect(removedMixed.results[0]?.action).toBe('removed');
    const remaining = await fs.readFile(hookPath, 'utf8');
    expect(remaining).toBe(customBody);
    expect(remaining).not.toContain(HOOK_START_MARKER);

    const noop = await uninstallHooks(repo);
    expect(noop.results[0]?.action).toBe('skipped');
  });

  it('throws MALFORMED_MARKERS when hook file has unbalanced markers', async () => {
    const repo = await initRepo();
    const { hooksDir } = await resolveHooksDir(repo);
    const hookPath = path.join(hooksDir, 'post-commit');
    await fs.mkdir(hooksDir, { recursive: true });
    await fs.writeFile(hookPath, `#!/bin/sh\n${HOOK_START_MARKER}\necho broken\n`, 'utf8');

    await expect(installHooks(repo)).rejects.toMatchObject({
      name: 'HookInstallerError',
      code: 'MALFORMED_MARKERS',
    });
  });

  it('skips installation with a warning when core.hooksPath is a tracked directory (e.g. .husky)', async () => {
    const repo = await initRepo();
    const huskyDir = path.join(repo, '.husky');
    await fs.mkdir(huskyDir, { recursive: true });
    await fs.writeFile(path.join(huskyDir, 'pre-commit'), '#!/bin/sh\nnpm test\n', { mode: 0o755 });
    git(repo, ['add', '.husky/pre-commit']);
    git(repo, ['commit', '-m', 'chore: add husky']);
    git(repo, ['config', 'core.hooksPath', '.husky']);

    const resolved = await resolveHooksDir(repo);
    expect(resolved.isTrackedHooksPath).toBe(true);

    const res = await installHooks(repo);
    expect(res.results[0]?.action).toBe('skipped');
    expect(res.results[0]?.skipReason).toBe('tracked-hooks-path');
    expect(res.results[0]?.warning).toBeTruthy();

    await expect(fs.access(path.join(huskyDir, 'post-commit'))).rejects.toThrow();
    expect(git(repo, ['status', '--porcelain'])).toBe('');
  });

  it('skips installation when core.hooksPath points to the repo root (.) and allows gitignored dirs', async () => {
    const repo = await initRepo();
    git(repo, ['config', 'core.hooksPath', '.']);

    const rootRes = await installHooks(repo);
    expect(rootRes.results[0]?.action).toBe('skipped');
    expect(rootRes.results[0]?.skipReason).toBe('tracked-hooks-path');
    await expect(fs.access(path.join(repo, 'post-commit'))).rejects.toThrow();

    await fs.writeFile(path.join(repo, '.gitignore'), '.local-hooks/\n', 'utf8');
    git(repo, ['add', '.gitignore']);
    git(repo, ['commit', '-m', 'chore: ignore local hooks']);
    git(repo, ['config', 'core.hooksPath', '.local-hooks']);

    const ignoredRes = await installHooks(repo);
    expect(ignoredRes.results[0]?.action).toBe('created');
    expect(git(repo, ['status', '--porcelain'])).toBe('');
  });

  it('installs normally when core.hooksPath points outside the repository', async () => {
    const repo = await initRepo();
    const externalHooks = await makeTempDir('worklog-ext-hooks-');
    git(repo, ['config', 'core.hooksPath', externalHooks]);

    const resolved = await resolveHooksDir(repo);
    expect(resolved.isTrackedHooksPath).toBe(false);

    const res = await installHooks(repo);
    expect(res.results[0]?.action).toBe('created');
    expect(await fs.realpath(res.hooksDir)).toBe(await fs.realpath(externalHooks));
  });

  it('resolves hooks correctly inside a Git worktree', async () => {
    const repo = await initRepo();
    await fs.writeFile(path.join(repo, 'README.md'), 'init\n', 'utf8');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-m', 'initial commit']);

    const worktreeBase = await makeTempDir('worklog-wt-');
    const worktreePath = path.join(worktreeBase, 'feature-wt');
    git(repo, ['worktree', 'add', '-b', 'feature/wt', worktreePath]);

    const res = await installHooks(worktreePath);
    expect(res.results[0]?.action).toBe('created');
    expect(await fs.realpath(res.hooksDir)).toBe(await fs.realpath(path.join(repo, '.git', 'hooks')));
  });

  it('throws NOT_A_GIT_REPO outside a Git repository', async () => {
    const plainDir = await makeTempDir('worklog-no-git-');
    await expect(installHooks(plainDir)).rejects.toBeInstanceOf(HookInstallerError);
    await expect(installHooks(plainDir)).rejects.toMatchObject({ code: 'NOT_A_GIT_REPO' });
  });

  it.skipIf(process.platform === 'win32')('skips symlinked hook files without reading, overwriting, or chmodding their targets', async () => {
    const repo = await initRepo();
    const outsideDir = await makeTempDir('worklog-hook-outside-');
    const secretFile = path.join(outsideDir, 'target.txt');
    await fs.writeFile(secretFile, 'SECRET_DATA\n', { mode: 0o600 });

    const { hooksDir } = await resolveHooksDir(repo);
    await fs.mkdir(hooksDir, { recursive: true });
    await fs.symlink(secretFile, path.join(hooksDir, 'post-commit'));

    const res = await installHooks(repo, { hooks: ['post-commit'] });
    expect(res.results[0]).toMatchObject({
      hook: 'post-commit',
      action: 'skipped',
      skipReason: 'unsafe-hook-path',
    });
    expect(await fs.readFile(secretFile, 'utf8')).toBe('SECRET_DATA\n');
    expect((await fs.stat(secretFile)).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32')('skips installation and uninstallation when hooksDir itself is a symlink', async () => {
    const repo = await initRepo();
    const externalDir = await makeTempDir('worklog-ext-hooks-dir-');
    const { hooksDir } = await resolveHooksDir(repo);
    await fs.rm(hooksDir, { recursive: true, force: true });
    await fs.symlink(externalDir, hooksDir);

    const installed = await installHooks(repo);
    expect(installed.results.every((r) => r.action === 'skipped' && r.skipReason === 'unsafe-hook-path')).toBe(true);
    expect(await fs.readdir(externalDir)).toEqual([]);

    const uninstalled = await uninstallHooks(repo);
    expect(uninstalled.results.every((r) => r.action === 'skipped' && r.skipReason === 'unsafe-hook-path')).toBe(true);
  });
});
