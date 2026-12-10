import { execFile } from 'node:child_process';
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

const readExistingFile = async (filePath: string): Promise<{ readonly content: string; readonly mode: number } | undefined> => {
  try {
    const [content, stats] = await Promise.all([
      fs.readFile(filePath, 'utf8'),
      fs.stat(filePath),
    ]);
    return { content, mode: stats.mode & 0o777 };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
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

  await fs.mkdir(hooksDir, { recursive: true });
  const results: HookResult[] = [];

  for (const hook of hooks) {
    const snippet = await readTemplate(templatesDir, hook);
    const hookPath = path.join(hooksDir, hook);
    const existing = await readExistingFile(hookPath);
    const upserted = upsertMarkerBlock(existing?.content, snippet, hook);

    if (upserted.action !== 'unchanged') {
      await fs.writeFile(hookPath, upserted.content, 'utf8');
    }

    if (existing === undefined) {
      await fs.chmod(hookPath, NEW_HOOK_MODE);
    } else if ((existing.mode & OWNER_EXEC_BIT) === 0) {
      await fs.chmod(hookPath, existing.mode | OWNER_EXEC_BIT);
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
  const results: HookResult[] = [];

  for (const hook of hooks) {
    const hookPath = path.join(hooksDir, hook);
    const existing = await readExistingFile(hookPath);
    if (existing === undefined) {
      results.push({ hook, path: hookPath, action: 'skipped' });
      continue;
    }

    const removed = removeMarkerBlock(existing.content, hook);
    if (removed.action === 'deleted') {
      await fs.unlink(hookPath);
    } else if (removed.action === 'removed' && removed.content !== undefined) {
      await fs.writeFile(hookPath, removed.content, 'utf8');
    }

    results.push({ hook, path: hookPath, action: removed.action });
  }

  return { hooksDir, results };
};
