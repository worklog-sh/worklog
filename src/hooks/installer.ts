import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeMarkerBlock, upsertMarkerBlock } from './markers.js';
import {
  DEFAULT_HOOKS,
  type HookName,
  type HookResult,
  HookInstallerError,
  type InstallHooksOptions,
  type InstallHooksResult,
  type ResolvedHooksDir,
  type UninstallHooksResult,
} from './types.js';

const GIT_TIMEOUT_MS = 5000;
const NEW_HOOK_MODE = 0o755;
const OWNER_EXEC_BIT = 0o100;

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

const defaultTemplatesDir = (): string => {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates', 'hooks');
};

const readTemplate = async (templatesDir: string, hook: HookName): Promise<string> => {
  const templatePath = path.join(templatesDir, hook);
  try {
    return await fs.readFile(templatePath, 'utf8');
  } catch (error) {
    throw new HookInstallerError(
      'TEMPLATE_NOT_FOUND',
      `Hook template not found for "${hook}".`,
      { cause: error },
    );
  }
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
    return { kind: 'unsafe', reason: 'Skipped Git hook: target hook file is a symbolic link.' };
  }
  if (!stats.isFile()) {
    return { kind: 'unsafe', reason: 'Skipped Git hook: target hook path is not a regular file.' };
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
      return { safe: false, reason: 'Skipped Git hooks: hooks directory is a symbolic link.' };
    }
    if (!stat.isDirectory()) {
      return { safe: false, reason: 'Skipped Git hooks: hooks path is not a directory.' };
    }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ENOTDIR' || code === 'ELOOP') {
      return { safe: false, reason: 'Skipped Git hooks: hooks directory path is invalid or cyclic.' };
    }
    if (code !== 'ENOENT') {
      throw error;
    }
  }
  return { safe: true };
};

/** Idempotently installs WorkLog Git hooks without clobbering existing or tracked hooks. */
export const installHooks = async (
  repoPath: string,
  options: InstallHooksOptions = {},
): Promise<InstallHooksResult> => {
  const hooks = options.hooks ?? DEFAULT_HOOKS;
  const templatesDir = options.templatesDir ?? defaultTemplatesDir();
  const { hooksDir, isTrackedHooksPath } = await resolveHooksDir(repoPath);

  if (isTrackedHooksPath) {
    const warning = 'Skipped Git hook installation: core.hooksPath points to a Git-tracked directory; configure the hook manually to avoid dirtying git status.';
    const results: HookResult[] = hooks.map((hook) => ({
      hook,
      path: path.join(hooksDir, hook),
      action: 'skipped',
      skipReason: 'tracked-hooks-path',
      warning,
    }));
    return { hooksDir, results };
  }

  const dirSafety = await checkHooksDirSafety(hooksDir);
  if (!dirSafety.safe) {
    const results: HookResult[] = hooks.map((hook) => ({
      hook,
      path: path.join(hooksDir, hook),
      action: 'skipped',
      skipReason: 'unsafe-hook-path',
      warning: dirSafety.reason,
    }));
    return { hooksDir, results };
  }

  await fs.mkdir(hooksDir, { recursive: true });
  const results: HookResult[] = [];

  for (const hook of hooks) {
    const snippet = await readTemplate(templatesDir, hook);
    const hookPath = path.join(hooksDir, hook);
    const existing = await readExistingFile(hookPath);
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

    const upserted = upsertMarkerBlock(
      existing.kind === 'file' ? existing.content : undefined,
      snippet,
      hook,
    );
    const targetMode = existing.kind === 'missing'
      ? NEW_HOOK_MODE
      : (existing.mode | OWNER_EXEC_BIT);

    if (upserted.action !== 'unchanged') {
      await writeHookAtomic(hookPath, upserted.content, targetMode);
    } else if (existing.kind === 'file' && (existing.mode & OWNER_EXEC_BIT) === 0 && process.platform !== 'win32') {
      await fs.chmod(hookPath, targetMode);
    }

    results.push({ hook, path: hookPath, action: upserted.action });
  }

  return { hooksDir, results };
};

/** Removes only WorkLog's marker block, deleting the hook file if nothing else remains. */
export const uninstallHooks = async (
  repoPath: string,
  hooks: readonly HookName[] = DEFAULT_HOOKS,
): Promise<UninstallHooksResult> => {
  const { hooksDir } = await resolveHooksDir(repoPath);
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

    const removed = removeMarkerBlock(existing.content, hook);
    if (removed.action === 'deleted') {
      await fs.unlink(hookPath);
    } else if (removed.action === 'removed' && removed.content !== undefined) {
      await writeHookAtomic(hookPath, removed.content, existing.mode);
    }

    results.push({ hook, path: hookPath, action: removed.action });
  }

  return { hooksDir, results };
};
