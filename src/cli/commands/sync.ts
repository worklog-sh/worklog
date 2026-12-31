import fs from 'node:fs';
import {
  ConfigError,
  createSyncClient,
  generateSyncToken,
  loadConfig,
  recordManualSyncSuccess,
  resolveRcLabel,
  resolveRcPath,
  runSync,
  updateRcConfig,
  validateSyncToken,
  validateSyncUrl,
  type SyncMode,
  type SyncResult,
  type WorkLogConfig,
} from '../../core/index.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
import { booleanOption, optionalDbPath, stringOption, UsageError } from './io.js';

export const SYNC_HELP = [
  'Usage: worklog sync [options]',
  '       wl sync token [--rotate] [--json]',
  '       wl sync setup <url> [--token <token>] [--json]',
  '       wl sync code [--json]',
  '',
  'Sync local WorkLog data with a worklog-sync server and manage sync credentials.',
  '',
  'Subcommands:',
  '  token          Print your sync token (generates and saves one when missing; --rotate replaces it)',
  '  setup <url>    Save syncUrl (and token, or auto-generate one if missing) in ~/.worklogrc',
  '  code           Request a single-use 3-minute pairing code for connecting a phone AI app',
  '',
  'Options:',
  '      --push-only       Push local changes without pulling remote changes',
  '      --pull-only       Pull remote changes without pushing local changes',
  '      --db <path>       Override database path',
  '      --rotate          Replace the stored syncToken (with "token")',
  '      --url <url>       Sync server URL (with "setup")',
  '      --token <token>   Sync bearer token (with "setup")',
  '      --json            Output structured JSON',
  '  -h, --help            Show this help',
  '',
  'Configure with "wl sync setup <url>", WORKLOG_SYNC_URL / WORKLOG_SYNC_TOKEN, or ~/.worklogrc.',
].join('\n');

const SYNC_FLAG_OPTIONS = {
  'push-only': { type: 'boolean' },
  'pull-only': { type: 'boolean' },
  db: { type: 'string' },
  rotate: { type: 'boolean' },
  url: { type: 'string' },
  token: { type: 'string' },
  json: { type: 'boolean' },
} as const;

const rejectFlag = (values: ParsedArgs['values'], name: string, usageNote: string): void => {
  if (values[name] !== undefined) {
    throw new UsageError(`--${name} is only supported with ${usageNote}.`);
  }
};

const rejectSyncRunFlags = (values: ParsedArgs['values']): void => {
  rejectFlag(values, 'rotate', '"wl sync token"');
  rejectFlag(values, 'url', '"wl sync setup"');
  rejectFlag(values, 'token', '"wl sync setup"');
};

const rejectSubcommandSyncFlags = (values: ParsedArgs['values']): void => {
  rejectFlag(values, 'push-only', '"wl sync"');
  rejectFlag(values, 'pull-only', '"wl sync"');
  rejectFlag(values, 'db', '"wl sync"');
};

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

const requireSyncConfig = (
  ctx: CommandContext,
  dbPath?: string,
): WorkLogConfig & { readonly syncUrl: string; readonly syncToken: string } => {
  const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
  if (config.syncUrl === undefined || config.syncToken === undefined) {
    throw new UsageError(
      'Sync is not configured. Run "wl sync setup <url>" or set WORKLOG_SYNC_URL and WORKLOG_SYNC_TOKEN.',
    );
  }
  if (config.syncTokenFromRc === true) {
    warnLooseRcPermissions(ctx);
  }
  return { ...config, syncUrl: config.syncUrl, syncToken: config.syncToken };
};

const formatExpiry = (seconds: number): string => {
  if (seconds >= 60 && seconds % 60 === 0) {
    return `${seconds / 60}m`;
  }
  if (seconds >= 60) {
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  return `${seconds}s`;
};

const validateFlagValue = (fn: () => string): string => {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new UsageError(error.message, { cause: error });
    }
    throw error;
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

const runTokenSubcommand = (ctx: CommandContext, values: ParsedArgs['values'], rest: readonly string[]): void => {
  rejectSubcommandSyncFlags(values);
  rejectFlag(values, 'url', '"wl sync setup"');
  rejectFlag(values, 'token', '"wl sync setup"');
  if (rest.length > 0) {
    throw new UsageError('Usage: worklog sync token [--rotate] [--json]');
  }

  const config = ctx.loadConfig();
  const rotate = booleanOption(values, 'rotate') === true;
  const json = booleanOption(values, 'json') === true;
  const rcLabel = resolveRcLabel(ctx.env);

  if (!rotate && config.syncToken !== undefined) {
    const source = config.syncTokenFromRc === true ? 'config' : 'env';
    if (json) {
      ctx.io.stdout(JSON.stringify({ token: config.syncToken, source, created: false, rotated: false }, null, 2));
    } else {
      ctx.io.stdout(config.syncToken);
    }
    if (source === 'env') {
      ctx.io.stderr(`worklog: note: WORKLOG_SYNC_TOKEN is set in your environment and overrides ${rcLabel}.`);
    }
    return;
  }

  const hadExisting = config.syncToken !== undefined;
  const created = !hadExisting;
  const rotated = hadExisting;
  const token = generateSyncToken();
  updateRcConfig({ syncToken: token }, { env: ctx.env, homeDir: ctx.homeDir, cwd: ctx.cwd });
  const envOverride = (ctx.env.WORKLOG_SYNC_TOKEN?.trim() ?? '') !== '';

  if (json) {
    ctx.io.stdout(JSON.stringify({
      token,
      source: 'config',
      created,
      rotated,
      ...(envOverride ? { envOverride: true } : {}),
    }, null, 2));
  } else {
    ctx.io.stdout(token);
    const action = rotated
      ? `worklog: generated a new syncToken and saved it in ${rcLabel}. Update WORKLOG_SYNC_TOKEN on your server to match.`
      : `worklog: generated a new syncToken and saved it in ${rcLabel}. Set WORKLOG_SYNC_TOKEN on your server to match.`;
    const envNote = envOverride
      ? ` Note: WORKLOG_SYNC_TOKEN is set in your environment and overrides ${rcLabel}.`
      : '';
    ctx.io.stderr(`${action}${envNote}`);
  }
};

const runSetupSubcommand = (ctx: CommandContext, values: ParsedArgs['values'], rest: readonly string[]): void => {
  rejectSubcommandSyncFlags(values);
  rejectFlag(values, 'rotate', '"wl sync token"');
  if (rest.length > 1) {
    throw new UsageError('Usage: worklog sync setup <url> [--token <token>] [--json]');
  }

  const urlFlag = stringOption(values, 'url');
  const positionalUrl = rest[0];
  if (positionalUrl !== undefined && urlFlag !== undefined) {
    throw new UsageError('Provide the sync URL either as a positional argument or with --url, not both.');
  }

  const config = ctx.loadConfig();
  const rawTokenFlag = stringOption(values, 'token');
  const rawUrl = positionalUrl ?? urlFlag;
  if (rawUrl === undefined && (rawTokenFlag === undefined || config.syncUrl === undefined)) {
    throw new UsageError('Usage: worklog sync setup <url> [--token <token>]');
  }

  const urlSource = positionalUrl !== undefined ? 'sync setup' : '--url';
  const urlToWrite = rawUrl !== undefined
    ? validateFlagValue(() => validateSyncUrl(rawUrl, urlSource))
    : undefined;
  let rcSyncUrl: string | undefined;
  if (urlToWrite === undefined) {
    try {
      const rcOnlyEnv = ctx.env.WORKLOG_CONFIG === undefined ? {} : { WORKLOG_CONFIG: ctx.env.WORKLOG_CONFIG };
      rcSyncUrl = loadConfig({ env: rcOnlyEnv, homeDir: ctx.homeDir, cwd: ctx.cwd }).syncUrl;
    } catch {
      rcSyncUrl = undefined;
    }
  }
  const syncUrl = urlToWrite ?? rcSyncUrl ?? config.syncUrl!;

  let tokenToWrite: string | undefined;
  let tokenCreated = false;
  if (rawTokenFlag !== undefined) {
    tokenToWrite = validateFlagValue(() => validateSyncToken(rawTokenFlag, '--token'));
  } else if (config.syncToken === undefined) {
    tokenToWrite = generateSyncToken();
    tokenCreated = true;
  }

  updateRcConfig(
    {
      ...(urlToWrite === undefined ? {} : { syncUrl: urlToWrite }),
      ...(tokenToWrite === undefined ? {} : { syncToken: tokenToWrite }),
    },
    { env: ctx.env, homeDir: ctx.homeDir, cwd: ctx.cwd },
  );

  const rcLabel = resolveRcLabel(ctx.env);
  const envUrl = ctx.env.WORKLOG_SYNC_URL?.trim() ?? '';
  if (envUrl !== '') {
    try {
      if (validateSyncUrl(envUrl, 'WORKLOG_SYNC_URL') !== syncUrl) {
        ctx.io.stderr(`worklog: note: WORKLOG_SYNC_URL is set in your environment and overrides ${rcLabel}.`);
      }
    } catch {
      ctx.io.stderr(`worklog: note: WORKLOG_SYNC_URL is set in your environment and overrides ${rcLabel}.`);
    }
  }
  const envTokenSet = (ctx.env.WORKLOG_SYNC_TOKEN?.trim() ?? '') !== '';
  if (envTokenSet && tokenToWrite !== undefined) {
    ctx.io.stderr(`worklog: note: WORKLOG_SYNC_TOKEN is set in your environment and overrides ${rcLabel}.`);
  } else if (envTokenSet && tokenToWrite === undefined) {
    ctx.io.stderr(`worklog: note: syncToken is supplied by WORKLOG_SYNC_TOKEN and was not written to ${rcLabel}.`);
  }
  if (urlToWrite === undefined && rcSyncUrl === undefined && envUrl !== '') {
    ctx.io.stderr(`worklog: note: WORKLOG_SYNC_URL is set in your environment and was not written to ${rcLabel}.`);
  }

  const tokenSource = (tokenToWrite !== undefined || config.syncTokenFromRc === true) ? 'config' : 'env';
  if (booleanOption(values, 'json') === true) {
    ctx.io.stdout(JSON.stringify({
      syncUrl,
      tokenSource,
      tokenCreated,
      ...(tokenCreated ? { token: tokenToWrite } : {}),
    }, null, 2));
    return;
  }

  if (tokenCreated) {
    const savedLine = urlToWrite !== undefined
      ? `Saved syncUrl (${syncUrl}) and generated a new syncToken in ${rcLabel}.`
      : `Generated a new syncToken in ${rcLabel}.`;
    ctx.io.stdout([
      savedLine,
      `Token: ${tokenToWrite}`,
      'Set WORKLOG_SYNC_TOKEN on your server to match, then run "wl sync".',
    ].join('\n'));
    return;
  }
  const savedLabel = urlToWrite !== undefined && tokenToWrite !== undefined
    ? `Saved syncUrl (${syncUrl}) and syncToken in ${rcLabel}.`
    : tokenToWrite !== undefined
      ? `Saved syncToken in ${rcLabel}.`
      : `Saved syncUrl (${syncUrl}) in ${rcLabel}.`;
  ctx.io.stdout(`${savedLabel}\nRun "wl sync" to sync, or "wl sync token" to print your token.`);
};

const runCodeSubcommand = async (
  ctx: CommandContext,
  values: ParsedArgs['values'],
  rest: readonly string[],
): Promise<void> => {
  rejectSubcommandSyncFlags(values);
  rejectFlag(values, 'rotate', '"wl sync token"');
  rejectFlag(values, 'url', '"wl sync setup"');
  rejectFlag(values, 'token', '"wl sync setup"');
  if (rest.length > 0) {
    throw new UsageError('Usage: worklog sync code [--json]');
  }

  const config = requireSyncConfig(ctx);

  const client = createSyncClient({ syncUrl: config.syncUrl, syncToken: config.syncToken });
  const result = await client.createPairCode();
  const mcpUrl = `${config.syncUrl}/mcp`;

  if (booleanOption(values, 'json') === true) {
    ctx.io.stdout(JSON.stringify({
      code: result.code,
      expiresAt: result.expiresAt,
      expiresIn: result.expiresIn,
      mcpUrl,
    }, null, 2));
    return;
  }

  ctx.io.stdout([
    `Pairing code: ${result.code}`,
    `Expires in:   ${formatExpiry(result.expiresIn)} (single use)`,
    `MCP URL:      ${mcpUrl}`,
    'Enter this code on the Connect WorkLog page to approve your phone AI app.',
  ].join('\n'));
};

const runDefaultSync = async (ctx: CommandContext, values: ParsedArgs['values']): Promise<void> => {
  rejectSyncRunFlags(values);
  const mode = resolveSyncMode(values);
  const dbPath = optionalDbPath(values);
  const config = requireSyncConfig(ctx, dbPath);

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
};

export const handler: CommandHandler = {
  help: SYNC_HELP,
  options: SYNC_FLAG_OPTIONS,
  allowPositionals: true,
  async run(ctx, { positionals, values }) {
    const [subcommand, ...rest] = positionals;
    if (subcommand === undefined) {
      await runDefaultSync(ctx, values);
      return;
    }
    switch (subcommand) {
      case 'token':
        runTokenSubcommand(ctx, values, rest);
        return;
      case 'setup':
        runSetupSubcommand(ctx, values, rest);
        return;
      case 'code':
        await runCodeSubcommand(ctx, values, rest);
        return;
      default:
        throw new UsageError('Unknown sync subcommand. Run "worklog sync --help" to see usage.');
    }
  },
};
