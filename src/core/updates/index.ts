import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  mergeUpdateCache,
  readUpdateCache,
  resolveUpdateCachePath,
  shouldNotifyCli,
  shouldNotifyMcp,
  shouldRefreshCache,
} from './cache.js';
import { formatCliUpdateNotice, formatMcpUpdateHint } from './format.js';
import { shouldSuppressCli, shouldSuppressMcp } from './guards.js';
import { isNewerVersion, isValidPackageName, isValidSemver } from './semver.js';
import {
  CHECK_INTERVAL_MS,
  DEFAULT_REGISTRY_BASE_URL,
  MCP_ELIGIBLE_TOOLS,
  MCP_MAX_PENDING_CHECKS,
  MCP_RECHECK_INTERVAL_MS,
  UPDATE_ENV,
  WORKER_TIMEOUT_MS,
  type CliUpdateContext,
  type McpEligibleTool,
  type McpUpdateContext,
  type McpUpdateHint,
  type McpUpdateNotifier,
  type PackageMetadata,
  type UpdateCache,
  type UpdateEnvRecord,
  type WorkerPayload,
} from './types.js';

export {
  emptyUpdateCache,
  mergeUpdateCache,
  readUpdateCache,
  resolveUpdateCachePath,
  shouldNotifyCli,
  shouldNotifyMcp,
  shouldRefreshCache,
} from './cache.js';
export {
  detectInstallContext,
  formatCliUpdateNotice,
  formatMcpUpdateHint,
  formatUpdateCommand,
  type InstallContext,
} from './format.js';
export { shouldSuppressCli, shouldSuppressMcp } from './guards.js';
export {
  MAX_PACKAGE_NAME_LENGTH,
  MAX_VERSION_LENGTH,
  compareSemver,
  isNewerVersion,
  isValidPackageName,
  isValidSemver,
} from './semver.js';
export {
  CHECK_INTERVAL_MS,
  CLI_NOTIFY_INTERVAL_MS,
  DEFAULT_REGISTRY_BASE_URL,
  FAILURE_BACKOFF_MS,
  MAX_RESPONSE_BYTES,
  MCP_ELIGIBLE_TOOLS,
  MCP_MAX_PENDING_CHECKS,
  MCP_NOTIFY_INTERVAL_MS,
  MCP_RECHECK_INTERVAL_MS,
  UPDATE_CACHE_FILE_NAME,
  UPDATE_ENV,
  WORKER_TIMEOUT_MS,
  type CliUpdateContext,
  type McpEligibleTool,
  type McpUpdateContext,
  type McpUpdateHint,
  type McpUpdateNotifier,
  type PackageMetadata,
  type UpdateCache,
  type UpdateEnvRecord,
  type WorkerPayload,
} from './types.js';
export { buildRegistryUrl, runUpdateWorker, type RunUpdateWorkerOptions } from './worker.js';

const ELIGIBLE_TOOL_SET: ReadonlySet<string> = new Set(MCP_ELIGIBLE_TOOLS);

let cachedPackageMeta: PackageMetadata | undefined;

/** Reads package name and version from package.json (same relative path in src/ and dist/). */
export const readPackageMeta = (): PackageMetadata => {
  if (cachedPackageMeta !== undefined) {
    return cachedPackageMeta;
  }
  try {
    const raw: unknown = JSON.parse(
      fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
    );
    const name = typeof raw === 'object' && raw !== null && 'name' in raw && typeof raw.name === 'string'
      ? raw.name
      : '';
    const version = typeof raw === 'object' && raw !== null && 'version' in raw && typeof raw.version === 'string'
      ? raw.version
      : '0.0.0';
    cachedPackageMeta = { name, version };
  } catch {
    cachedPackageMeta = { name: '', version: '0.0.0' };
  }
  return cachedPackageMeta;
};

const isMcpEligibleTool = (toolName: string): toolName is McpEligibleTool => {
  return ELIGIBLE_TOOL_SET.has(toolName);
};

const resolveRegistryBaseUrl = (env: UpdateEnvRecord): string => {
  const override = env[UPDATE_ENV.registryUrl]?.trim();
  return override !== undefined && override !== '' ? override : DEFAULT_REGISTRY_BASE_URL;
};

const resolveWorkerPath = (): string => {
  return fileURLToPath(new URL('./worker.js', import.meta.url));
};

const maybeSpawnRefreshWorker = (options: {
  readonly packageName: string;
  readonly cachePath: string;
  readonly cache: UpdateCache;
  readonly now: number;
  readonly env: UpdateEnvRecord;
}): void => {
  if (!isValidPackageName(options.packageName)) {
    return;
  }
  if (!shouldRefreshCache(options.cache, options.now)) {
    return;
  }
  const workerPath = resolveWorkerPath();
  if (!fs.existsSync(workerPath)) {
    return;
  }

  mergeUpdateCache(options.cachePath, () => ({ lastAttemptAt: options.now }));

  const payload: WorkerPayload = {
    packageName: options.packageName,
    registryBaseUrl: resolveRegistryBaseUrl(options.env),
    cachePath: options.cachePath,
    timeoutMs: WORKER_TIMEOUT_MS,
  };
  const child = spawn(process.execPath, [workerPath, JSON.stringify(payload)], {
    cwd: os.tmpdir(),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => {
    // Swallow ENOENT / EACCES from best-effort background refresh.
  });
  child.unref();
};

/** Checks local update cache, prints a 1-line stderr notice if due, and triggers background refresh. */
export const checkAndNotifyUpdate = (ctx: CliUpdateContext): void => {
  try {
    if (shouldSuppressCli(ctx)) {
      return;
    }
    const env = ctx.env ?? process.env;
    const now = ctx.now ?? Date.now();
    const cachePath = resolveUpdateCachePath(env, ctx.homeDir);
    const cache = readUpdateCache(cachePath);

    if (shouldNotifyCli(cache, ctx.currentVersion, now) && cache.latestVersion !== null) {
      const notice = formatCliUpdateNotice({
        currentVersion: ctx.currentVersion,
        latestVersion: cache.latestVersion,
        packageName: ctx.packageName,
        argv1: ctx.argv1 ?? process.argv[1],
        env,
      });
      const stderr = ctx.stderr ?? process.stderr;
      stderr.write(`${notice}\n`);
      mergeUpdateCache(cachePath, () => ({
        lastNotifiedAt: now,
        lastNotifiedVersion: cache.latestVersion,
      }));
    }

    maybeSpawnRefreshWorker({
      packageName: ctx.packageName,
      cachePath,
      cache,
      now,
      env,
    });
  } catch {
    // Update notification is best-effort and must never interfere with CLI commands.
  }
};

/** Creates a per-process MCP notifier that refreshes at startup and yields at most one hint. */
export const createMcpUpdateNotifier = (ctx: McpUpdateContext): McpUpdateNotifier => {
  const env = ctx.env ?? process.env;
  const getNow = ctx.now ?? (() => Date.now());
  let sessionState: 'pending' | 'done' = 'pending';
  let lastDiskCheckAt: number | null = null;
  let pendingDiskChecks = 0;

  return {
    triggerBackgroundRefresh(): void {
      try {
        if (shouldSuppressMcp(ctx)) {
          return;
        }
        const now = getNow();
        const cachePath = resolveUpdateCachePath(env, ctx.homeDir);
        const cache = readUpdateCache(cachePath);
        maybeSpawnRefreshWorker({
          packageName: ctx.packageName,
          cachePath,
          cache,
          now,
          env,
        });
      } catch {
        // Keep MCP startup silent and resilient on any failure.
      }
    },

    consumeHintForTool(toolName: string, isError = false): McpUpdateHint | null {
      try {
        if (isError || !isMcpEligibleTool(toolName) || sessionState === 'done') {
          return null;
        }
        if (shouldSuppressMcp(ctx)) {
          sessionState = 'done';
          return null;
        }
        const now = getNow();
        if (pendingDiskChecks >= MCP_MAX_PENDING_CHECKS) {
          sessionState = 'done';
          return null;
        }
        if (lastDiskCheckAt !== null && now - lastDiskCheckAt < MCP_RECHECK_INTERVAL_MS) {
          return null;
        }

        lastDiskCheckAt = now;
        pendingDiskChecks += 1;

        const cachePath = resolveUpdateCachePath(env, ctx.homeDir);
        const cache = readUpdateCache(cachePath);

        if (
          cache.latestVersion !== null &&
          isValidSemver(cache.latestVersion) &&
          isNewerVersion(cache.latestVersion, ctx.currentVersion)
        ) {
          if (shouldNotifyMcp(cache, ctx.currentVersion, now)) {
            sessionState = 'done';
            mergeUpdateCache(cachePath, () => ({
              lastMcpNotifiedAt: now,
              lastMcpNotifiedVersion: cache.latestVersion,
            }));
            return formatMcpUpdateHint({
              currentVersion: ctx.currentVersion,
              latestVersion: cache.latestVersion,
              packageName: ctx.packageName,
              argv1: ctx.argv1 ?? process.argv[1],
              env,
            });
          }
          if (cache.lastCheckedAt !== null && now - cache.lastCheckedAt < CHECK_INTERVAL_MS) {
            sessionState = 'done';
            return null;
          }
        } else if (cache.lastCheckedAt !== null && now - cache.lastCheckedAt < CHECK_INTERVAL_MS) {
          sessionState = 'done';
          return null;
        }

        if (pendingDiskChecks >= MCP_MAX_PENDING_CHECKS) {
          sessionState = 'done';
        }
        return null;
      } catch {
        return null;
      }
    },
  };
};
