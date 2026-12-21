import { execFileSync } from 'node:child_process';

const DEFAULT_TIMEOUT_MS = 150;
const ORIGIN_HEAD_PREFIX = 'refs/remotes/origin/';
const FALLBACK_BASE_REFS = ['origin/main', 'origin/master', 'main', 'master'] as const;
const GIT_SHA_RE = /^[0-9a-f]{7,64}$/i;

export type BranchDriftReason =
  | 'previous_branch_deleted'
  | 'previous_branch_merged'
  | 'cut_from_base';

export type BranchDriftCheckInput = {
  readonly cwd: string;
  readonly currentBranch: string | null;
  /** Prior checkpoint branches ordered oldest -> newest (most recent last). */
  readonly priorBranches: readonly (string | null)[];
  /** Per-git-call timeout in milliseconds (default: 150). */
  readonly timeoutMs?: number;
};

export type BranchDriftResult = {
  readonly drifted: boolean;
  readonly reason?: BranchDriftReason;
  readonly currentBranch?: string;
  readonly previousBranch?: string;
  readonly baseRef?: string;
};

type GitRunResult =
  | { readonly kind: 'ok'; readonly stdout: string }
  | { readonly kind: 'exit'; readonly code: number }
  | { readonly kind: 'error' };

type BaseBranch = {
  readonly baseRef: string;
  readonly baseName: string;
};

type PrevRefLookup =
  | { readonly kind: 'found'; readonly ref: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'error' };

const NOT_DRIFTED: BranchDriftResult = { drifted: false };

const runGit = (args: readonly string[], cwd: string, timeoutMs: number): GitRunResult => {
  try {
    const stdout = execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { kind: 'ok', stdout: stdout.trim() };
  } catch (error) {
    const err = error as { status?: unknown; signal?: unknown; code?: unknown };
    if (err.code !== 'ETIMEDOUT' && err.signal == null && typeof err.status === 'number') {
      return { kind: 'exit', code: err.status };
    }
    return { kind: 'error' };
  }
};

const resolveBaseBranch = (cwd: string, timeoutMs: number): BaseBranch | null => {
  const sym = runGit(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], cwd, timeoutMs);
  if (sym.kind === 'error') {
    return null;
  }
  if (sym.kind === 'ok' && sym.stdout.startsWith(ORIGIN_HEAD_PREFIX)) {
    const baseName = sym.stdout.slice(ORIGIN_HEAD_PREFIX.length).trim();
    if (baseName !== '') {
      return { baseRef: `origin/${baseName}`, baseName };
    }
  } else if (sym.kind === 'exit' && sym.code === 128) {
    return null;
  }

  for (const candidate of FALLBACK_BASE_REFS) {
    const check = runGit(['rev-parse', '--verify', '--quiet', candidate], cwd, timeoutMs);
    if (check.kind === 'error') {
      return null;
    }
    if (check.kind === 'ok') {
      const baseName = candidate.startsWith('origin/') ? candidate.slice('origin/'.length) : candidate;
      return { baseRef: candidate, baseName };
    }
    if (check.code === 128) {
      return null;
    }
  }
  return null;
};

const resolvePrevRef = (cwd: string, previousBranch: string, timeoutMs: number): PrevRefLookup => {
  const candidates = [`refs/heads/${previousBranch}`, `refs/remotes/origin/${previousBranch}`] as const;
  for (const candidate of candidates) {
    const check = runGit(['show-ref', '--verify', '--quiet', candidate], cwd, timeoutMs);
    if (check.kind === 'ok') {
      return { kind: 'found', ref: candidate };
    }
    if (check.kind === 'error' || check.code !== 1) {
      return { kind: 'error' };
    }
  }
  return { kind: 'missing' };
};

/** Offline local Git check to detect when a thread logs for the first time on a fresh branch cut off the base branch. */
export const detectBranchDrift = (input: BranchDriftCheckInput): BranchDriftResult => {
  const currentBranch = input.currentBranch?.trim() ?? '';
  if (currentBranch === '') {
    return NOT_DRIFTED;
  }

  const normalizedPrior: string[] = [];
  const seenBranches = new Set<string>();
  for (const raw of input.priorBranches) {
    const branch = raw?.trim() ?? '';
    if (branch !== '') {
      seenBranches.add(branch);
      normalizedPrior.push(branch);
    }
  }
  if (seenBranches.size === 0 || seenBranches.has(currentBranch)) {
    return NOT_DRIFTED;
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const base = resolveBaseBranch(input.cwd, timeoutMs);
  if (base === null || currentBranch === base.baseName) {
    return NOT_DRIFTED;
  }

  // Pick the most recent non-base branch so starting/noting on main never triggers a false merge hint.
  let previousBranch: string | undefined;
  for (let i = normalizedPrior.length - 1; i >= 0; i -= 1) {
    const branch = normalizedPrior[i];
    if (branch !== undefined && branch !== base.baseName) {
      previousBranch = branch;
      break;
    }
  }
  if (previousBranch === undefined) {
    return NOT_DRIFTED;
  }

  const prevRef = resolvePrevRef(input.cwd, previousBranch, timeoutMs);
  if (prevRef.kind === 'error') {
    return NOT_DRIFTED;
  }
  if (prevRef.kind === 'missing') {
    return {
      drifted: true,
      reason: 'previous_branch_deleted',
      currentBranch,
      previousBranch,
      baseRef: base.baseRef,
    };
  }

  const prevMerged = runGit(['merge-base', '--is-ancestor', prevRef.ref, base.baseRef], input.cwd, timeoutMs);
  if (prevMerged.kind === 'ok') {
    return {
      drifted: true,
      reason: 'previous_branch_merged',
      currentBranch,
      previousBranch,
      baseRef: base.baseRef,
    };
  }
  if (prevMerged.kind === 'error' || prevMerged.code !== 1) {
    return NOT_DRIFTED;
  }

  const mb = runGit(['merge-base', 'HEAD', prevRef.ref], input.cwd, timeoutMs);
  if (mb.kind === 'error') {
    return NOT_DRIFTED;
  }
  if (mb.kind === 'exit') {
    return mb.code === 1
      ? {
          drifted: true,
          reason: 'cut_from_base',
          currentBranch,
          previousBranch,
          baseRef: base.baseRef,
        }
      : NOT_DRIFTED;
  }
  if (!GIT_SHA_RE.test(mb.stdout)) {
    return NOT_DRIFTED;
  }

  const sharedOnlyBase = runGit(['merge-base', '--is-ancestor', mb.stdout, base.baseRef], input.cwd, timeoutMs);
  if (sharedOnlyBase.kind === 'ok') {
    return {
      drifted: true,
      reason: 'cut_from_base',
      currentBranch,
      previousBranch,
      baseRef: base.baseRef,
    };
  }
  return NOT_DRIFTED;
};
