export type HookName = 'post-commit' | 'post-merge' | 'post-checkout';

export const LEGACY_HOOKS: readonly HookName[] = ['post-commit', 'post-merge', 'post-checkout'];

export const HOOK_START_MARKER = '# >>> worklog-hook-start';
export const HOOK_END_MARKER = '# <<< worklog-hook-end';

export type HookAction = 'removed' | 'deleted' | 'skipped';

export type HookSkipReason = 'tracked-hooks-path' | 'unsafe-hook-path' | 'malformed-markers';

export type UninstallHooksOptions = {
  readonly hooks?: readonly HookName[];
  readonly dryRun?: boolean;
  readonly resolved?: ResolvedHooksDir;
};

export type HookResult = {
  readonly hook: HookName;
  readonly path: string;
  readonly action: HookAction;
  readonly skipReason?: HookSkipReason;
  readonly warning?: string;
};

export type ResolvedHooksDir = {
  readonly hooksDir: string;
  readonly isTrackedHooksPath: boolean;
};

export type UninstallHooksResult = {
  readonly hooksDir: string;
  readonly results: readonly HookResult[];
};

export type HookInstallerErrorCode =
  | 'NOT_A_GIT_REPO'
  | 'MALFORMED_MARKERS'
  | 'GIT_ERROR';

export class HookInstallerError extends Error {
  readonly code: HookInstallerErrorCode;

  constructor(code: HookInstallerErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HookInstallerError';
    this.code = code;
  }
}
