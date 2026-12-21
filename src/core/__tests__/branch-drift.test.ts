import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectBranchDrift } from '../branch-drift.js';

const tempDirs: string[] = [];

const makeTempDir = (prefix = 'worklog-drift-unit-'): string => {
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

const initRepo = (defaultBranch = 'main'): string => {
  const repo = makeTempDir('worklog-drift-repo-');
  git(repo, ['init', '-b', defaultBranch]);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test User']);
  commitFile(repo, 'README.md', '# repo\n', 'initial commit');
  return repo;
};

const initRepoWithOrigin = (defaultBranch = 'main'): { repo: string; origin: string } => {
  const origin = makeTempDir('worklog-drift-origin-');
  git(origin, ['init', '--bare', '-b', defaultBranch]);

  const repo = initRepo(defaultBranch);
  git(repo, ['remote', 'add', 'origin', origin]);
  git(repo, ['push', '-u', 'origin', defaultBranch]);
  git(repo, ['remote', 'set-head', 'origin', defaultBranch]);
  return { repo, origin };
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe('detectBranchDrift', () => {
  it('detects cut_from_base after a squash-merge to origin/main', () => {
    const { repo } = initRepoWithOrigin('main');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'feature a\n', 'feat: add a');

    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--squash', 'feature-a']);
    git(repo, ['commit', '-m', 'feat: add a (#1)']);
    git(repo, ['push', 'origin', 'main']);

    git(repo, ['checkout', '-b', 'fix-b', 'origin/main']);

    const result = detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: ['feature-a'],
    });
    expect(result).toEqual({
      drifted: true,
      reason: 'cut_from_base',
      currentBranch: 'fix-b',
      previousBranch: 'feature-a',
      baseRef: 'origin/main',
    });
  });

  it('detects previous_branch_merged after a regular --no-ff merge to origin/main', () => {
    const { repo } = initRepoWithOrigin('main');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'feature a\n', 'feat: add a');

    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--no-ff', 'feature-a', '-m', 'Merge feature-a']);
    git(repo, ['push', 'origin', 'main']);

    git(repo, ['checkout', '-b', 'fix-b', 'origin/main']);

    const result = detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: ['feature-a'],
    });
    expect(result).toEqual({
      drifted: true,
      reason: 'previous_branch_merged',
      currentBranch: 'fix-b',
      previousBranch: 'feature-a',
      baseRef: 'origin/main',
    });
  });

  it('detects previous_branch_deleted when the previous branch was removed locally and remotely', () => {
    const { repo } = initRepoWithOrigin('main');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'feature a\n', 'feat: add a');

    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--no-ff', 'feature-a', '-m', 'Merge feature-a']);
    git(repo, ['push', 'origin', 'main']);
    git(repo, ['branch', '-d', 'feature-a']);

    git(repo, ['checkout', '-b', 'fix-b', 'origin/main']);

    const result = detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: ['feature-a'],
    });
    expect(result).toEqual({
      drifted: true,
      reason: 'previous_branch_deleted',
      currentBranch: 'fix-b',
      previousBranch: 'feature-a',
      baseRef: 'origin/main',
    });
  });

  it('stays silent when the new branch is cut from unmerged commits on the previous branch (stacked / CI fix)', () => {
    const { repo } = initRepoWithOrigin('main');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'feature a\n', 'feat: add a');

    git(repo, ['checkout', '-b', 'feature-a-ci-fix']);
    commitFile(repo, 'ci.txt', 'ci fix\n', 'fix: ci');

    const result = detectBranchDrift({
      cwd: repo,
      currentBranch: 'feature-a-ci-fix',
      priorBranches: ['feature-a'],
    });
    expect(result).toEqual({ drifted: false });
  });

  it('falls back to local master when no origin remote exists', () => {
    const repo = initRepo('master');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');

    git(repo, ['checkout', 'master']);
    git(repo, ['merge', '--squash', 'feature-a']);
    git(repo, ['commit', '-m', 'squash feature-a']);
    git(repo, ['checkout', '-b', 'fix-b', 'master']);

    const result = detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: [null, 'feature-a', null],
    });
    expect(result).toEqual({
      drifted: true,
      reason: 'cut_from_base',
      currentBranch: 'fix-b',
      previousBranch: 'feature-a',
      baseRef: 'master',
    });
  });

  it('returns drifted: true (cut_from_base) when HEAD and previousBranch have unrelated histories', () => {
    const repo = initRepo('main');

    git(repo, ['checkout', '--orphan', 'orphan-prev']);
    git(repo, ['rm', '-rf', '.']);
    commitFile(repo, 'orphan.txt', 'orphan\n', 'orphan root');

    git(repo, ['checkout', '-b', 'fix-b', 'main']);

    const result = detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: ['orphan-prev'],
    });
    expect(result).toEqual({
      drifted: true,
      reason: 'cut_from_base',
      currentBranch: 'fix-b',
      previousBranch: 'orphan-prev',
      baseRef: 'main',
    });
  });

  it('stays silent when currentBranch was already seen, equals the base branch, or has no prior baseline', () => {
    const { repo } = initRepoWithOrigin('main');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');
    git(repo, ['checkout', 'main']);

    // On base branch itself.
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'main',
      priorBranches: ['feature-a'],
    })).toEqual({ drifted: false });

    // Already seen in priorBranches (dedupe).
    git(repo, ['checkout', '-b', 'fix-b', 'origin/main']);
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: ['feature-a', 'fix-b'],
    })).toEqual({ drifted: false });

    // No baseline branches yet.
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: [null, null],
    })).toEqual({ drifted: false });

    // Detached HEAD / null currentBranch.
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: null,
      priorBranches: ['feature-a'],
    })).toEqual({ drifted: false });
  });

  it('fails closed outside a Git repository or on an invalid directory', () => {
    const plainDir = makeTempDir('worklog-drift-plain-');
    expect(detectBranchDrift({
      cwd: plainDir,
      currentBranch: 'fix-b',
      priorBranches: ['feature-a'],
    })).toEqual({ drifted: false });

    expect(detectBranchDrift({
      cwd: path.join(plainDir, 'does-not-exist'),
      currentBranch: 'fix-b',
      priorBranches: ['feature-a'],
    })).toEqual({ drifted: false });
  });

  it('ignores base-branch entries when selecting previousBranch so starting or noting on main does not false-positive', () => {
    const { repo } = initRepoWithOrigin('main');

    // Workflow 1: thread started on main -> cut first feature branch -> silent.
    git(repo, ['checkout', '-b', 'feat/oauth', 'origin/main']);
    commitFile(repo, 'oauth.txt', 'oauth\n', 'feat: oauth');
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'feat/oauth',
      priorBranches: ['main'],
    })).toEqual({ drifted: false });

    // Workflow 2: unmerged feat/oauth -> temp note on main -> stacked feat/oauth-fix -> silent.
    git(repo, ['checkout', '-b', 'feat/oauth-fix']);
    commitFile(repo, 'fix.txt', 'fix\n', 'fix: oauth ci');
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'feat/oauth-fix',
      priorBranches: ['feat/oauth', 'main'],
    })).toEqual({ drifted: false });

    // Workflow 3: feat/oauth merged to origin/main -> note on main -> fresh fix-b -> hints using feat/oauth.
    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--no-ff', 'feat/oauth', '-m', 'Merge feat/oauth']);
    git(repo, ['push', 'origin', 'main']);
    git(repo, ['checkout', '-b', 'fix-b', 'origin/main']);
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: ['feat/oauth', 'main'],
    })).toEqual({
      drifted: true,
      reason: 'previous_branch_merged',
      currentBranch: 'fix-b',
      previousBranch: 'feat/oauth',
      baseRef: 'origin/main',
    });
  });

  it('resolves custom origin/HEAD default branches (e.g., origin/develop) via symbolic-ref', () => {
    const { repo } = initRepoWithOrigin('develop');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');

    git(repo, ['checkout', 'develop']);
    git(repo, ['merge', '--squash', 'feature-a']);
    git(repo, ['commit', '-m', 'squash a']);
    git(repo, ['push', 'origin', 'develop']);
    git(repo, ['checkout', '-b', 'fix-b', 'origin/develop']);

    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: ['feature-a'],
    })).toEqual({
      drifted: true,
      reason: 'cut_from_base',
      currentBranch: 'fix-b',
      previousBranch: 'feature-a',
      baseRef: 'origin/develop',
    });
  });

  it('falls back to refs/remotes/origin/<prev> when the local branch was deleted but the remote branch still exists', () => {
    const { repo } = initRepoWithOrigin('main');

    git(repo, ['checkout', '-b', 'feature-a']);
    commitFile(repo, 'a.txt', 'a\n', 'feat: a');
    git(repo, ['push', '-u', 'origin', 'feature-a']);

    // Stacked branch off unmerged feature-a, then delete local feature-a while origin/feature-a stays.
    git(repo, ['checkout', '-b', 'feature-a-fix']);
    git(repo, ['branch', '-D', 'feature-a']);
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'feature-a-fix',
      priorBranches: ['feature-a'],
    })).toEqual({ drifted: false });

    // Merge origin/feature-a into main, keep origin/feature-a, cut fix-b -> previous_branch_merged.
    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--no-ff', 'origin/feature-a', '-m', 'Merge feature-a']);
    git(repo, ['push', 'origin', 'main']);
    git(repo, ['checkout', '-b', 'fix-b', 'origin/main']);
    expect(detectBranchDrift({
      cwd: repo,
      currentBranch: 'fix-b',
      priorBranches: ['feature-a'],
    })).toEqual({
      drifted: true,
      reason: 'previous_branch_merged',
      currentBranch: 'fix-b',
      previousBranch: 'feature-a',
      baseRef: 'origin/main',
    });
  });
});
