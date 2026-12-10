import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installHooks } from '../../hooks/installer.js';
import { upsertMarkerBlock } from '../../hooks/markers.js';
import { HookInstallerError } from '../../hooks/types.js';
import type { DetectedGit, InitOptions, InitRuntime, WireStepResult } from '../types.js';

const HOOK_NAME = 'post-commit' as const;
const TRACKED_HOOKS_WARNING =
  'core.hooksPath points to a Git-tracked directory; skipped to avoid dirtying git status. Add manually to post-commit: worklog add "$(git log -1 --pretty=%s)" --source git --branch "$(git rev-parse --abbrev-ref HEAD)" >/dev/null 2>&1 || true';

const defaultHooksTemplatesDir = (): string => {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'templates', 'hooks');
};

const readOptionalFile = async (filePath: string): Promise<string | undefined> => {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
};

const formatHookTarget = (hookPath: string, repoRoot: string): string => {
  const rel = path.relative(repoRoot, hookPath);
  const label = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
    ? rel.split(path.sep).join('/')
    : hookPath;
  return `Git hook post-commit (${label})`;
};

/** Idempotently installs the passive post-commit Git hook via src/hooks/installer.ts. */
export const wireGitHook = async (
  git: DetectedGit,
  runtime: Pick<InitRuntime, 'hooksTemplatesDir'>,
  options: Pick<InitOptions, 'dryRun' | 'skipHooks'>,
): Promise<WireStepResult> => {
  if (options.skipHooks === true) {
    return {
      category: 'hooks',
      target: 'Git hook post-commit',
      status: 'skipped',
      detail: 'Skipped via --skip-hooks',
    };
  }

  if (!git.inRepo || git.root === undefined) {
    return {
      category: 'hooks',
      target: 'Git hook post-commit',
      status: 'skipped',
      detail: 'Not inside a Git repository',
    };
  }

  const hooksDir = git.hooksDir ?? path.join(git.root, '.git', 'hooks');
  const hookPath = path.join(hooksDir, HOOK_NAME);
  const target = formatHookTarget(hookPath, git.root);

  if (git.isTrackedHooksPath) {
    return {
      category: 'hooks',
      target,
      path: hookPath,
      status: 'warning',
      detail: TRACKED_HOOKS_WARNING,
    };
  }

  const templatesDir = runtime.hooksTemplatesDir ?? defaultHooksTemplatesDir();

  if (options.dryRun === true) {
    const [snippet, existing] = await Promise.all([
      fs.readFile(path.join(templatesDir, HOOK_NAME), 'utf8'),
      readOptionalFile(hookPath),
    ]);
    try {
      const planned = upsertMarkerBlock(existing, snippet, HOOK_NAME);
      return {
        category: 'hooks',
        target,
        path: hookPath,
        status: planned.action === 'unchanged' ? 'already_configured' : 'wired',
        detail: planned.action === 'unchanged'
          ? 'Already installed'
          : `Would install post-commit hook (${planned.action})`,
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
    const installed = await installHooks(git.root, {
      hooks: [HOOK_NAME],
      templatesDir,
    });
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
        target: formatHookTarget(entry.path, git.root),
        path: entry.path,
        status: 'warning',
        detail: TRACKED_HOOKS_WARNING,
      };
    }
    if (entry.action === 'unchanged') {
      return {
        category: 'hooks',
        target: formatHookTarget(entry.path, git.root),
        path: entry.path,
        status: 'already_configured',
        detail: 'Already installed',
      };
    }
    return {
      category: 'hooks',
      target: formatHookTarget(entry.path, git.root),
      path: entry.path,
      status: 'wired',
      detail: `Installed post-commit hook (${entry.action})`,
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
