export { installHooks, resolveHooksDir, uninstallHooks } from './installer.js';
export { formatMarkerBlock, removeMarkerBlock, stripShebang, upsertMarkerBlock } from './markers.js';
export {
  DEFAULT_HOOKS,
  HOOK_END_MARKER,
  HOOK_START_MARKER,
  HookInstallerError,
  type HookAction,
  type HookInstallerErrorCode,
  type HookName,
  type HookResult,
  type HookSkipReason,
  type InstallHooksOptions,
  type InstallHooksResult,
  type ResolvedHooksDir,
  type UninstallHooksResult,
} from './types.js';
