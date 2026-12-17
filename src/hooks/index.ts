export { resolveHooksDir, uninstallHooks } from './installer.js';
export { removeMarkerBlock, type RemoveMarkerResult } from './markers.js';
export {
  HOOK_END_MARKER,
  HOOK_START_MARKER,
  HookInstallerError,
  LEGACY_HOOKS,
  type HookAction,
  type HookInstallerErrorCode,
  type HookName,
  type HookResult,
  type HookSkipReason,
  type ResolvedHooksDir,
  type UninstallHooksOptions,
  type UninstallHooksResult,
} from './types.js';
