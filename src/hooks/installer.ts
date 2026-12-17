import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { removeMarkerBlock } from './markers.js';
import {
  LEGACY_HOOKS,
  type HookResult,
  HookInstallerError,
  type ResolvedHooksDir,
  type UninstallHooksOptions,
  type UninstallHooksResult,
} from './types.js';

const GIT_TIMEOUT_MS = 5000;
const TRACKED_HOOKS_WARNING =
  'Skipped legacy Git hook cleanup: core.hooksPath points to a Git-tracked directory; remove any WorkLog marker block manually if present.';

type GitExecResult = {
  readonly ok: boolean;
  readonly stdout: string;
  readonly exitCode: number | null;
  readonly error?: Error;
};

const runGit = (args: readonly string[], cwd: string): Promise<GitExecResult> => {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        if (error === null) {
          resolve({ ok: true, stdout: stdout.trim(), exitCode: 0 });
          return;
        }
        const exitCode = typeof error.code === 'number' ? error.code : null;
        resolve({ ok: false, stdout: stdout.trim(), exitCode, error });
      },
    );
  });
};

const realpathOrNearest = async (targetPath: string): Promise<string> => {
  const resolved = path.resolve(targetPath);
  try {
    return await fs.realpath(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent === resolved) {
      return resolved;
    }
    return path.join(await realpathOrNearest(parent), path.basename(resolved));
  }
};

const isPathInside = (parentDir: string, childPath: string): boolean => {
  const rel = path.relative(parentDir, childPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

type ExistingHookFile =
  | { readonly kind: 'missing' }
  | { readonly kind: 'unsafe'; readonly reason: string }
  | { readonly kind: 'file'; readonly content: string; readonly mode: number };

const readExistingFile = async (filePath: string): Promise<ExistingHookFile> => {
  let stats;
  try {
    stats = await fs.lstat(filePath);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { kind: 'missing' };
    }
    throw error;
  }
  if (stats.isSymbolicLink()) {
    return { kind: 'unsafe', reason: 'Skipped Git hook cleanup: target hook file is a symbolic link.' };
  }
  if (!stats.isFile()) {
    return { kind: 'unsafe', reason: 'Skipped Git hook cleanup: target hook path is not a regular file.' };
  }
  const content = await fs.readFile(filePath, 'utf8');
  return { kind: 'file', content, mode: stats.mode & 0o777 };
};

const writeHookAtomic = async (hookPath: string, content: string, mode: number): Promise<void> => {
  const tempPath = `${hookPath}.worklog-tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx', mode });
    if (process.platform !== 'win32') {
      await fs.chmod(tempPath, mode);
    }
    await fs.rename(tempPath, hookPath);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
};

const isTrackedCustomHooksPath = async (repoPath: string, hooksDir: string): Promise<boolean> => {
  const configured = await runGit(['config', '--get', 'core.hooksPath'], repoPath);
  if (!configured.ok || configured.stdout === '') {
    return false;
  }

  const toplevel = await runGit(['rev-parse', '--show-toplevel'], repoPath);
  if (!toplevel.ok || toplevel.stdout === '') {
    return false;
  }

  const [realRoot, realHooksDir] = await Promise.all([
    realpathOrNearest(toplevel.stdout),
    realpathOrNearest(hooksDir),
  ]);

  if (realHooksDir === realRoot) {
    return true;
  }
  if (!isPathInside(realRoot, realHooksDir)) {
    return false;
  }

  const relPosix = path.relative(realRoot, realHooksDir).split(path.sep).join('/');
  if (relPosix === '.git' || relPosix.startsWith('.git/')) {
    return false;
  }

  const tracked = await runGit(['ls-files', '--', relPosix], realRoot);
  if (tracked.ok && tracked.stdout !== '') {
    return true;
  }

  const ignored = await runGit(['check-ignore', '-q', '--', `${relPosix}/`], realRoot);
  return !ignored.ok;
};

/** Resolves the effective Git hooks directory (respecting core.hooksPath and worktrees). */
export const resolveHooksDir = async (repoPath: string): Promise<ResolvedHooksDir> => {
  const result = await runGit(['rev-parse', '--git-path', 'hooks'], repoPath);
  if (!result.ok || result.stdout === '') {
    const code = result.exitCode === 128 ? 'NOT_A_GIT_REPO' : 'GIT_ERROR';
    const message = code === 'NOT_A_GIT_REPO'
      ? 'Target directory is not a Git repository.'
      : 'Failed to resolve Git hooks directory.';
    throw new HookInstallerError(
      code,
      message,
      result.error === undefined ? undefined : { cause: result.error },
    );
  }

  const hooksDir = path.isAbsolute(result.stdout)
    ? path.normalize(result.stdout)
    : path.resolve(repoPath, result.stdout);
  const isTrackedHooksPath = await isTrackedCustomHooksPath(repoPath, hooksDir);

  return { hooksDir, isTrackedHooksPath };
};

const checkHooksDirSafety = async (
  hooksDir: string,
): Promise<{ readonly safe: true } | { readonly safe: false; readonly reason: string }> => {
  try {
    const stat = await fs.lstat(hooksDir);
    if (stat.isSymbolicLink()) {
      return { safe: false, reason: 'Skipped Git hook cleanup: hooks directory is a symbolic link.' };
    }
    if (!stat.isDirectory()) {
      return { safe: false, reason: 'Skipped Git hook cleanup: hooks path is not a directory.' };
    }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ENOTDIR' || code === 'ELOOP') {
      return { safe: false, reason: 'Skipped Git hook cleanup: hooks directory path is invalid or cyclic.' };
    }
    if (code !== 'ENOENT') {
      throw error;
    }
  }
  return { safe: true };
};

/** Removes only legacy WorkLog marker blocks, deleting hook files if nothing else remains. */
export const uninstallHooks = async (
  repoPath: string,
  options: UninstallHooksOptions = {},
): Promise<UninstallHooksResult> => {
  const hooks = options.hooks ?? LEGACY_HOOKS;
  const dryRun = options.dryRun === true;
  const { hooksDir, isTrackedHooksPath } = options.resolved ?? await resolveHooksDir(repoPath);

  if (isTrackedHooksPath) {
    return {
      hooksDir,
      results: hooks.map((hook) => ({
        hook,
        path: path.join(hooksDir, hook),
        action: 'skipped',
        skipReason: 'tracked-hooks-path',
        warning: TRACKED_HOOKS_WARNING,
      })),
    };
  }

  const dirSafety = await checkHooksDirSafety(hooksDir);
  if (!dirSafety.safe) {
    return {
      hooksDir,
      results: hooks.map((hook) => ({
        hook,
        path: path.join(hooksDir, hook),
        action: 'skipped',
        skipReason: 'unsafe-hook-path',
        warning: dirSafety.reason,
      })),
    };
  }

  const results: HookResult[] = [];

  for (const hook of hooks) {
    const hookPath = path.join(hooksDir, hook);
    const existing = await readExistingFile(hookPath);
    if (existing.kind === 'missing') {
      results.push({ hook, path: hookPath, action: 'skipped' });
      continue;
    }
    if (existing.kind === 'unsafe') {
      results.push({
        hook,
        path: hookPath,
        action: 'skipped',
        skipReason: 'unsafe-hook-path',
        warning: existing.reason,
      });
      continue;
    }

    let removed;
    try {
      removed = removeMarkerBlock(existing.content, hook);
    } catch (error) {
      if (error instanceof HookInstallerError && error.code === 'MALFORMED_MARKERS') {
        results.push({
          hook,
          path: hookPath,
          action: 'skipped',
          skipReason: 'malformed-markers',
          warning: error.message,
        });
        continue;
      }
      throw error;
    }

    if (!dryRun) {
      if (removed.action === 'deleted') {
        await fs.unlink(hookPath);
      } else if (removed.action === 'removed' && removed.content !== undefined) {
        await writeHookAtomic(hookPath, removed.content, existing.mode);
      }
    }

    results.push({ hook, path: hookPath, action: removed.action });
  }

  return { hooksDir, results };
};
