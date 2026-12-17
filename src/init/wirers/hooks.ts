import path from 'node:path';
import { HookInstallerError, uninstallHooks } from '../../hooks/index.js';
import type { DetectedGit, InitOptions, WireStepResult } from '../types.js';

const TRACKED_HOOKS_WARNING =
  'core.hooksPath points to a Git-tracked directory; left untouched. Remove any WorkLog marker block manually if present.';

const formatRelativeLabel = (targetPath: string, repoRoot: string): string => {
  const rel = path.relative(repoRoot, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
    ? rel.split(path.sep).join('/')
    : targetPath;
};

const trackedHooksWarningStep = (hooksDir: string, repoRoot: string): WireStepResult => ({
  category: 'hooks',
  target: `Legacy Git hooks (${formatRelativeLabel(hooksDir, repoRoot)})`,
  path: hooksDir,
  status: 'warning',
  detail: TRACKED_HOOKS_WARNING,
});

/** Non-destructively strips legacy WorkLog Git hook blocks; returns no steps when none exist. */
export const cleanupLegacyGitHooks = async (
  git: DetectedGit,
  options: Pick<InitOptions, 'dryRun'>,
): Promise<readonly WireStepResult[]> => {
  if (!git.inRepo || git.root === undefined) {
    return [];
  }

  const hooksDir = git.hooksDir ?? path.join(git.root, '.git', 'hooks');
  if (git.isTrackedHooksPath) {
    return [trackedHooksWarningStep(hooksDir, git.root)];
  }

  const dryRun = options.dryRun === true;
  let cleanup;
  try {
    cleanup = await uninstallHooks(git.root, {
      dryRun,
      ...(git.hooksDir === undefined
        ? {}
        : { resolved: { hooksDir: git.hooksDir, isTrackedHooksPath: git.isTrackedHooksPath } }),
    });
  } catch (error) {
    if (error instanceof HookInstallerError) {
      return [{
        category: 'hooks',
        target: `Legacy Git hooks (${formatRelativeLabel(hooksDir, git.root)})`,
        path: hooksDir,
        status: 'warning',
        detail: `${error.message} Skipped legacy hook cleanup.`,
      }];
    }
    throw error;
  }

  if (cleanup.results.some((entry) => entry.skipReason === 'tracked-hooks-path')) {
    return [trackedHooksWarningStep(cleanup.hooksDir, git.root)];
  }

  const firstWarning = cleanup.results[0]?.warning;
  if (
    cleanup.results.length > 0
    && firstWarning !== undefined
    && cleanup.results.every((entry) => entry.skipReason === 'unsafe-hook-path' && entry.warning === firstWarning)
  ) {
    return [{
      category: 'hooks',
      target: `Legacy Git hooks (${formatRelativeLabel(cleanup.hooksDir, git.root)})`,
      path: cleanup.hooksDir,
      status: 'warning',
      detail: firstWarning,
    }];
  }

  const steps: WireStepResult[] = [];
  for (const entry of cleanup.results) {
    const label = formatRelativeLabel(entry.path, git.root);
    if (entry.action === 'deleted' || entry.action === 'removed') {
      steps.push({
        category: 'hooks',
        target: dryRun
          ? `Would remove legacy WorkLog hook block from ${label}`
          : `Removed legacy WorkLog hook block from ${label}`,
        path: entry.path,
        status: 'removed',
        detail: entry.action === 'deleted'
          ? 'Deleted WorkLog-only hook file'
          : 'Stripped WorkLog marker block and preserved existing hook script',
      });
      continue;
    }

    if (entry.skipReason !== undefined) {
      steps.push({
        category: 'hooks',
        target: `Legacy Git hook ${entry.hook} (${label})`,
        path: entry.path,
        status: 'warning',
        detail: entry.warning ?? 'Target hook path could not be cleaned automatically (left untouched)',
      });
    }
  }

  return steps;
};
