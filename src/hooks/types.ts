export type HookName = 'post-commit' | 'post-merge';

export const DEFAULT_HOOKS: readonly HookName[] = ['post-commit', 'post-merge'];

export const HOOK_START_MARKER = '# >>> worklog-hook-start';
export const HOOK_END_MARKER = '# <<< worklog-hook-end';

export type HookAction =
  | 'created'
  | 'appended'
  | 'updated'
  | 'unchanged'
  | 'removed'
  | 'deleted'
  | 'skipped';

export type HookSkipReason = 'tracked-hooks-path' | 'unsafe-hook-path';

export type InstallHooksOptions = {
  readonly hooks?: readonly HookName[];
  readonly templatesDir?: string;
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

export type InstallHooksResult = {
  readonly hooksDir: string;
  readonly results: readonly HookResult[];
};

export type UninstallHooksResult = {
  readonly hooksDir: string;
  readonly results: readonly HookResult[];
};

export type HookInstallerErrorCode =
  | 'NOT_A_GIT_REPO'
  | 'MALFORMED_MARKERS'
  | 'TEMPLATE_NOT_FOUND'
  | 'GIT_ERROR';

export class HookInstallerError extends Error {
  readonly code: HookInstallerErrorCode;

  constructor(code: HookInstallerErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HookInstallerError';
    this.code = code;
  }
}
