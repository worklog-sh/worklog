import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readGitBranch } from '../git-branch.js';

const mockFs = (files: Record<string, string>) => {
  const normalized = new Map(Object.entries(files).map(([filePath, content]) => [path.resolve(filePath), content]));
  return (filePath: string): string | null => normalized.get(path.resolve(filePath)) ?? null;
};

describe('readGitBranch', () => {
  it('reads the current branch from .git/HEAD in the repo root or a nested folder', () => {
    const readFile = mockFs({ '/repo/.git/HEAD': 'ref: refs/heads/feat/oauth-pkce\n' });
    expect(readGitBranch('/repo', readFile)).toBe('feat/oauth-pkce');
    expect(readGitBranch('/repo/packages/cli/src', readFile)).toBe('feat/oauth-pkce');
  });

  it('follows worktree .git files to the linked gitdir HEAD', () => {
    const readFile = mockFs({
      '/wt/.git': 'gitdir: ../main/.git/worktrees/wt\n',
      '/main/.git/worktrees/wt/HEAD': 'ref: refs/heads/hotfix/login\n',
    });
    expect(readGitBranch('/wt/sub/dir', readFile)).toBe('hotfix/login');
  });

  it('returns null for detached HEAD or outside a Git repo and never throws', () => {
    const detached = mockFs({ '/repo/.git/HEAD': '0123456789abcdef0123456789abcdef01234567\n' });
    expect(readGitBranch('/repo', detached)).toBeNull();
    expect(readGitBranch('/not-a-repo', mockFs({}))).toBeNull();
    expect(readGitBranch('/boom', () => { throw new Error('EACCES'); })).toBeNull();
  });
});
