import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOOK_END_MARKER,
  HOOK_START_MARKER,
  HookInstallerError,
  removeMarkerBlock,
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

const legacyBlock = `${HOOK_START_MARKER}\nworklog add --source git -- "Committed"\n${HOOK_END_MARKER}`;
const legacyHookFile = `#!/bin/sh\n\n${legacyBlock}\n`;

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('removeMarkerBlock', () => {
  it('signals deletion when stripping leaves only whitespace or a bare POSIX shebang', () => {
    expect(removeMarkerBlock(legacyHookFile, 'post-commit')).toEqual({
      content: undefined,
      action: 'deleted',
    });
    expect(removeMarkerBlock(`\n${legacyBlock}\n\n`, 'post-merge')).toEqual({
      content: undefined,
      action: 'deleted',
    });
  });

  it('preserves user lines before and after the WorkLog block verbatim', () => {
    const mixed = [
      '#!/bin/sh',
      'echo "before"',
      '',
      legacyBlock,
      '',
      'echo "after"',
      '',
    ].join('\n');

    expect(removeMarkerBlock(mixed, 'post-commit')).toEqual({
      content: '#!/bin/sh\necho "before"\n\necho "after"\n',
      action: 'removed',
    });
  });

  it('skips files without markers and throws MALFORMED_MARKERS on unbalanced or inverted markers', () => {
    const plain = '#!/bin/sh\necho "custom"\n';
    expect(removeMarkerBlock(plain, 'post-commit')).toEqual({
      content: plain,
      action: 'skipped',
    });

    expect(() => removeMarkerBlock(`#!/bin/sh\n${HOOK_START_MARKER}\necho broken\n`, 'post-commit'))
      .toThrow(HookInstallerError);
    expect(() => removeMarkerBlock(`${HOOK_END_MARKER}\n${HOOK_START_MARKER}\n`, 'post-commit'))
      .toThrow(HookInstallerError);
  });
});

describe('legacy hook uninstaller', () => {
  it('deletes WorkLog-only post-commit, post-merge, and post-checkout hooks and is idempotent', async () => {
    const repo = await initRepo();
    const { hooksDir } = await resolveHooksDir(repo);
    await fs.mkdir(hooksDir, { recursive: true });
    for (const hook of ['post-commit', 'post-merge', 'post-checkout']) {
      await fs.writeFile(path.join(hooksDir, hook), legacyHookFile, { mode: 0o755 });
    }

    const first = await uninstallHooks(repo);
    expect(first.results.map((r) => [r.hook, r.action])).toEqual([
      ['post-commit', 'deleted'],
      ['post-merge', 'deleted'],
      ['post-checkout', 'deleted'],
    ]);
    for (const hook of ['post-commit', 'post-merge', 'post-checkout']) {
      await expect(fs.access(path.join(hooksDir, hook))).rejects.toThrow();
    }

    const second = await uninstallHooks(repo);
    expect(second.results.every((r) => r.action === 'skipped' && r.skipReason === undefined)).toBe(true);
  });

  it('strips only the WorkLog block from mixed hooks while preserving user lines and file permissions', async () => {
    const repo = await initRepo();
    const { hooksDir } = await resolveHooksDir(repo);
    const hookPath = path.join(hooksDir, 'post-commit');
    await fs.mkdir(hooksDir, { recursive: true });
    const mixed = `#!/bin/sh\necho "before"\n\n${legacyBlock}\n\necho "after"\n`;
    await fs.writeFile(hookPath, mixed, { mode: 0o750 });
    if (process.platform !== 'win32') {
      await fs.chmod(hookPath, 0o750);
    }

    const res = await uninstallHooks(repo);
    expect(res.results.find((r) => r.hook === 'post-commit')?.action).toBe('removed');
    expect(await fs.readFile(hookPath, 'utf8')).toBe('#!/bin/sh\necho "before"\n\necho "after"\n');
    if (process.platform !== 'win32') {
      expect((await fs.stat(hookPath)).mode & 0o777).toBe(0o750);
    }
  });

  it('supports dryRun without modifying or deleting hook files', async () => {
    const repo = await initRepo();
    const { hooksDir } = await resolveHooksDir(repo);
    const hookPath = path.join(hooksDir, 'post-commit');
    await fs.mkdir(hooksDir, { recursive: true });
    await fs.writeFile(hookPath, legacyHookFile, { mode: 0o755 });

    const res = await uninstallHooks(repo, { dryRun: true });
    expect(res.results.find((r) => r.hook === 'post-commit')?.action).toBe('deleted');
    expect(await fs.readFile(hookPath, 'utf8')).toBe(legacyHookFile);
  });

  it('skips cleanup with a warning when core.hooksPath is a tracked directory (e.g. .husky)', async () => {
    const repo = await initRepo();
    const huskyDir = path.join(repo, '.husky');
    const huskyHook = path.join(huskyDir, 'post-commit');
    const trackedContent = `#!/bin/sh\necho husky\n\n${legacyBlock}\n`;
    await fs.mkdir(huskyDir, { recursive: true });
    await fs.writeFile(huskyHook, trackedContent, { mode: 0o755 });
    git(repo, ['add', '.husky/post-commit']);
    git(repo, ['commit', '-m', 'chore: add husky']);
    git(repo, ['config', 'core.hooksPath', '.husky']);

    const resolved = await resolveHooksDir(repo);
    expect(resolved.isTrackedHooksPath).toBe(true);

    const res = await uninstallHooks(repo);
    expect(res.results.every((r) => r.action === 'skipped' && r.skipReason === 'tracked-hooks-path')).toBe(true);
    expect(res.results[0]?.warning).toContain('manually');
    expect(await fs.readFile(huskyHook, 'utf8')).toBe(trackedContent);
    expect(git(repo, ['status', '--porcelain'])).toBe('');
  });

  it('protects repo root (.) as tracked hooksPath and allows gitignored or external hooksPath cleanup', async () => {
    const repo = await initRepo();
    git(repo, ['config', 'core.hooksPath', '.']);
    const rootRes = await uninstallHooks(repo);
    expect(rootRes.results[0]?.skipReason).toBe('tracked-hooks-path');

    await fs.writeFile(path.join(repo, '.gitignore'), '.local-hooks/\n', 'utf8');
    git(repo, ['add', '.gitignore']);
    git(repo, ['commit', '-m', 'chore: ignore local hooks']);
    const ignoredHooksDir = path.join(repo, '.local-hooks');
    await fs.mkdir(ignoredHooksDir, { recursive: true });
    await fs.writeFile(path.join(ignoredHooksDir, 'post-commit'), legacyHookFile, { mode: 0o755 });
    git(repo, ['config', 'core.hooksPath', '.local-hooks']);

    const ignoredRes = await uninstallHooks(repo);
    expect(ignoredRes.results.find((r) => r.hook === 'post-commit')?.action).toBe('deleted');
    await expect(fs.access(path.join(ignoredHooksDir, 'post-commit'))).rejects.toThrow();

    const externalHooks = await makeTempDir('worklog-ext-hooks-');
    await fs.writeFile(path.join(externalHooks, 'post-merge'), legacyHookFile, { mode: 0o755 });
    git(repo, ['config', 'core.hooksPath', externalHooks]);

    const extRes = await uninstallHooks(repo);
    expect(await fs.realpath(extRes.hooksDir)).toBe(await fs.realpath(externalHooks));
    expect(extRes.results.find((r) => r.hook === 'post-merge')?.action).toBe('deleted');
    await expect(fs.access(path.join(externalHooks, 'post-merge'))).rejects.toThrow();
  });

  it('resolves and cleans hooks inside a Git worktree', async () => {
    const repo = await initRepo();
    await fs.writeFile(path.join(repo, 'README.md'), 'init\n', 'utf8');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-m', 'initial commit']);

    const worktreeBase = await makeTempDir('worklog-wt-');
    const worktreePath = path.join(worktreeBase, 'feature-wt');
    git(repo, ['worktree', 'add', '-b', 'feature/wt', worktreePath]);

    const sharedHookPath = path.join(repo, '.git', 'hooks', 'post-commit');
    await fs.mkdir(path.dirname(sharedHookPath), { recursive: true });
    await fs.writeFile(sharedHookPath, legacyHookFile, { mode: 0o755 });

    const res = await uninstallHooks(worktreePath);
    expect(await fs.realpath(res.hooksDir)).toBe(await fs.realpath(path.join(repo, '.git', 'hooks')));
    expect(res.results.find((r) => r.hook === 'post-commit')?.action).toBe('deleted');
    await expect(fs.access(sharedHookPath)).rejects.toThrow();
  });

  it('reports malformed-markers warning per hook without aborting cleanup of other hooks', async () => {
    const repo = await initRepo();
    const { hooksDir } = await resolveHooksDir(repo);
    await fs.mkdir(hooksDir, { recursive: true });
    await fs.writeFile(path.join(hooksDir, 'post-commit'), `#!/bin/sh\n${HOOK_START_MARKER}\nbroken\n`, 'utf8');
    await fs.writeFile(path.join(hooksDir, 'post-merge'), legacyHookFile, { mode: 0o755 });

    const res = await uninstallHooks(repo);
    expect(res.results.find((r) => r.hook === 'post-commit')).toMatchObject({
      action: 'skipped',
      skipReason: 'malformed-markers',
    });
    expect(res.results.find((r) => r.hook === 'post-merge')?.action).toBe('deleted');
  });

  it('throws NOT_A_GIT_REPO outside a Git repository', async () => {
    const plainDir = await makeTempDir('worklog-no-git-');
    await expect(uninstallHooks(plainDir)).rejects.toBeInstanceOf(HookInstallerError);
    await expect(uninstallHooks(plainDir)).rejects.toMatchObject({ code: 'NOT_A_GIT_REPO' });
  });

  it.skipIf(process.platform === 'win32')('skips symlinked hook files and symlinked hooksDir without touching targets', async () => {
    const repo = await initRepo();
    const outsideDir = await makeTempDir('worklog-hook-outside-');
    const secretFile = path.join(outsideDir, 'target.txt');
    await fs.writeFile(secretFile, legacyHookFile, { mode: 0o600 });

    const { hooksDir } = await resolveHooksDir(repo);
    await fs.mkdir(hooksDir, { recursive: true });
    await fs.symlink(secretFile, path.join(hooksDir, 'post-commit'));

    const fileRes = await uninstallHooks(repo, { hooks: ['post-commit'] });
    expect(fileRes.results[0]).toMatchObject({
      hook: 'post-commit',
      action: 'skipped',
      skipReason: 'unsafe-hook-path',
    });
    expect(await fs.readFile(secretFile, 'utf8')).toBe(legacyHookFile);

    await fs.rm(hooksDir, { recursive: true, force: true });
    await fs.symlink(outsideDir, hooksDir);
    const dirRes = await uninstallHooks(repo);
    expect(dirRes.results.every((r) => r.action === 'skipped' && r.skipReason === 'unsafe-hook-path')).toBe(true);
  });
});
