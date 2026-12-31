import fs from 'node:fs';
import { recordManualSyncSuccess, resolveRcPath, runSync, type SyncMode, type SyncResult } from '../../core/index.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
import { booleanOption, optionalDbPath, UsageError } from './io.js';

export const SYNC_HELP = [
  'Usage: worklog sync [options]',
  '       wl sync [options]',
  '',
  'Sync local WorkLog data with a worklog-sync server.',
  '',
  'Options:',
  '      --push-only   Push local changes without pulling remote changes',
  '      --pull-only   Pull remote changes without pushing local changes',
  '      --db <path>   Override database path',
  '      --json        Output structured JSON',
  '  -h, --help        Show this help',
  '',
  'Configure with WORKLOG_SYNC_URL and WORKLOG_SYNC_TOKEN (or syncUrl / syncToken in ~/.worklogrc).',
].join('\n');

const SYNC_FLAG_OPTIONS = {
  'push-only': { type: 'boolean' },
  'pull-only': { type: 'boolean' },
  db: { type: 'string' },
  json: { type: 'boolean' },
} as const;

const resolveSyncMode = (values: ParsedArgs['values']): SyncMode => {
  const pushOnly = booleanOption(values, 'push-only') === true;
  const pullOnly = booleanOption(values, 'pull-only') === true;
  if (pushOnly && pullOnly) {
    throw new UsageError('--push-only and --pull-only cannot be used together.');
  }
  if (pushOnly) {
    return 'push';
  }
  if (pullOnly) {
    return 'pull';
  }
  return 'both';
};

const warnLooseRcPermissions = (ctx: CommandContext): void => {
  if (process.platform === 'win32') {
    return;
  }
  const rcPath = resolveRcPath(ctx.env, ctx.homeDir, ctx.cwd);
  try {
    const mode = fs.statSync(rcPath).mode;
    if ((mode & 0o077) !== 0) {
      ctx.io.stderr('worklog: warning: syncToken is stored in a config file readable by group/others; run chmod 600.');
    }
  } catch {
    // Best-effort permission check only.
  }
};

export const formatSyncSummary = (result: SyncResult): string => {
  const lines: string[] = [];
  if (result.mode === 'both' || result.mode === 'push') {
    lines.push(
      `Pushed: ${result.pushed.projects} projects, ${result.pushed.projectAliases} aliases, ` +
      `${result.pushed.threads} threads, ${result.pushed.checkpoints} checkpoints` +
      (result.pushed.duplicateCheckpoints > 0 ? ` (${result.pushed.duplicateCheckpoints} duplicates skipped)` : ''),
    );
  }
  if (result.mode === 'both' || result.mode === 'pull') {
    lines.push(
      `Pulled: ${result.pulled.projects} projects, ${result.pulled.projectAliases} aliases, ` +
      `${result.pulled.threads} threads, ${result.pulled.checkpoints} checkpoints ` +
      `(${result.pulled.pages} page${result.pulled.pages === 1 ? '' : 's'}, cursor ${result.cursor})`,
    );
  }
  return lines.join('\n');
};

export const handler: CommandHandler = {
  help: SYNC_HELP,
  options: SYNC_FLAG_OPTIONS,
  allowPositionals: false,
  async run(ctx, { values }) {
    const mode = resolveSyncMode(values);
    const dbPath = optionalDbPath(values);
    const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
    if (config.syncUrl === undefined || config.syncToken === undefined) {
      throw new UsageError(
        'Sync is not configured. Set WORKLOG_SYNC_URL and WORKLOG_SYNC_TOKEN (or syncUrl and syncToken in ~/.worklogrc).',
      );
    }
    if (config.syncTokenFromRc === true) {
      warnLooseRcPermissions(ctx);
    }

    const app = await ctx.openApp(config);
    const startedIso = new Date().toISOString();
    let result: SyncResult;
    try {
      result = await runSync({
        storage: app.storage,
        syncUrl: config.syncUrl,
        syncToken: config.syncToken,
        mode,
      });
    } finally {
      await app.close();
    }
    try {
      recordManualSyncSuccess({
        homeDir: ctx.homeDir,
        syncUrl: config.syncUrl,
        dbPath: config.dbPath,
        mode,
        startedIso,
      });
    } catch {
      // Auto-sync watermark updates are best-effort only.
    }

    if (booleanOption(values, 'json') === true) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
    } else {
      ctx.io.stdout(formatSyncSummary(result));
    }
  },
};
