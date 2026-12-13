import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installHooks } from '../../hooks/installer.js';
import { upsertMarkerBlock } from '../../hooks/markers.js';
import { DEFAULT_HOOKS, HookInstallerError, type HookName } from '../../hooks/types.js';
import type { DetectedGit, InitOptions, InitRuntime, WireStepResult } from '../types.js';
import { checkSafeTargetPath, readOptionalFile } from './fs-utils.js';

const HOOKS_LABEL = `Git hooks (${DEFAULT_HOOKS.join(', ')})`;
const TRACKED_HOOKS_WARNING =
  'core.hooksPath points to a Git-tracked directory; skipped to avoid dirtying git status. Add manually to post-commit/post-merge: worklog add --source git --branch "$(git rev-parse --abbrev-ref HEAD)" -- "Committed: $(git log -1 --pretty=%s)" >/dev/null 2>&1 || true';

const defaultHooksTemplatesDir = (): string => {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'templates', 'hooks');
};

const formatHookTarget = (hook: HookName, hookPath: string, repoRoot: string): string => {
  const rel = path.relative(repoRoot, hookPath);
  const label = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
    ? rel.split(path.sep).join('/')
    : hookPath;
  return `Git hook ${hook} (${label})`;
};

const wireSingleHook = async (
  hook: HookName,
  repoRoot: string,
  hooksDir: string,
  templatesDir: string,
  dryRun: boolean,
): Promise<WireStepResult> => {
  const hookPath = path.join(hooksDir, hook);
  const target = formatHookTarget(hook, hookPath, repoRoot);

  if (dryRun) {
    try {
      const dirStat = await fs.lstat(hooksDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        return {
          category: 'hooks',
          target,
          path: hookPath,
          status: 'warning',
          detail: 'Skipped Git hooks: hooks directory is a symbolic link or not a directory.',
        };
      }
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code !== 'ENOENT') {
        return {
          category: 'hooks',
          target,
          path: hookPath,
          status: 'warning',
          detail: 'Skipped Git hooks: hooks directory path is unsafe (left untouched).',
        };
      }
    }
    const safety = await checkSafeTargetPath(hookPath, hooksDir);
    if (!safety.safe) {
      return {
        category: 'hooks',
        target,
        path: hookPath,
        status: 'warning',
        detail: safety.reason,
      };
    }
    const [snippet, existing] = await Promise.all([
      fs.readFile(path.join(templatesDir, hook), 'utf8'),
      readOptionalFile(hookPath),
    ]);
    try {
      const planned = upsertMarkerBlock(existing, snippet, hook);
      return {
        category: 'hooks',
        target,
        path: hookPath,
        status: planned.action === 'unchanged' ? 'already_configured' : 'wired',
        detail: planned.action === 'unchanged'
          ? 'Already installed'
          : `Would install ${hook} hook (${planned.action})`,
      };
    } catch (error) {
      if (error instanceof HookInstallerError && error.code === 'MALFORMED_MARKERS') {
        return {
          category: 'hooks',
          target,
          path: hookPath,
          status: 'warning',
          detail: error.message,
        };
      }
      throw error;
    }
  }

  try {
    const installed = await installHooks(repoRoot, { hooks: [hook], templatesDir });
    const entry = installed.results[0];
    if (entry === undefined) {
      return {
        category: 'hooks',
        target,
        path: hookPath,
        status: 'skipped',
        detail: 'No hooks configured',
      };
    }
    if (entry.action === 'skipped' && entry.skipReason === 'tracked-hooks-path') {
      return {
        category: 'hooks',
        target: formatHookTarget(hook, entry.path, repoRoot),
        path: entry.path,
        status: 'warning',
        detail: TRACKED_HOOKS_WARNING,
      };
    }
    if (entry.action === 'skipped' && entry.skipReason === 'unsafe-hook-path') {
      return {
        category: 'hooks',
        target: formatHookTarget(hook, entry.path, repoRoot),
        path: entry.path,
        status: 'warning',
        detail: entry.warning ?? 'Target hook path is unsafe (left untouched)',
      };
    }
    if (entry.action === 'unchanged') {
      return {
        category: 'hooks',
        target: formatHookTarget(hook, entry.path, repoRoot),
        path: entry.path,
        status: 'already_configured',
        detail: 'Already installed',
      };
    }
    return {
      category: 'hooks',
      target: formatHookTarget(hook, entry.path, repoRoot),
      path: entry.path,
      status: 'wired',
      detail: `Installed ${hook} hook (${entry.action})`,
    };
  } catch (error) {
    if (error instanceof HookInstallerError && error.code === 'MALFORMED_MARKERS') {
      return {
        category: 'hooks',
        target,
        path: hookPath,
        status: 'warning',
        detail: error.message,
      };
    }
    throw error;
  }
};

/** Idempotently installs passive Git hooks (post-commit, post-merge) via src/hooks/installer.ts. */
export const wireGitHooks = async (
  git: DetectedGit,
  runtime: Pick<InitRuntime, 'hooksTemplatesDir'>,
  options: Pick<InitOptions, 'dryRun' | 'skipHooks'>,
): Promise<readonly WireStepResult[]> => {
  if (options.skipHooks === true) {
    return [{
      category: 'hooks',
      target: HOOKS_LABEL,
      status: 'skipped',
      detail: 'Skipped via --skip-hooks',
    }];
  }

  if (!git.inRepo || git.root === undefined) {
    return [{
      category: 'hooks',
      target: HOOKS_LABEL,
      status: 'skipped',
      detail: 'Not inside a Git repository',
    }];
  }

  const hooksDir = git.hooksDir ?? path.join(git.root, '.git', 'hooks');

  if (git.isTrackedHooksPath) {
    return [{
      category: 'hooks',
      target: HOOKS_LABEL,
      path: hooksDir,
      status: 'warning',
      detail: TRACKED_HOOKS_WARNING,
    }];
  }

  const templatesDir = runtime.hooksTemplatesDir ?? defaultHooksTemplatesDir();
  const dryRun = options.dryRun === true;
  const steps: WireStepResult[] = [];
  for (const hook of DEFAULT_HOOKS) {
    steps.push(await wireSingleHook(hook, git.root, hooksDir, templatesDir, dryRun));
  }
  return steps;
};
