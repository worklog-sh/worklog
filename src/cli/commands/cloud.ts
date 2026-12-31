import { ConfigError, isAutoSyncEnabled } from '../../core/index.js';
import { openUrlInBrowser, type OpenBrowserOptions } from '../browser.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
import { booleanOption, UsageError } from './io.js';

export const WORKLOG_CLOUD_WAITLIST_URL = 'https://worklog.sh/cloud';
export const WORKLOG_CLOUD_URL_ENV = 'WORKLOG_CLOUD_URL';

export const CLOUD_FEATURES: readonly string[] = [
  'Hosted cross-device sync with zero server setup',
  'Shared team memory across engineers and their AI coding agents',
  'Automated Slack, Linear, and GitHub rollups',
];

export const LOCAL_TIER_NOTE =
  'Phase 1 local CLI and MCP server remain 100% free, open-source (Apache-2.0), and offline-first.';

export type CloudSyncState =
  | 'configured'
  | 'missing_token'
  | 'missing_url'
  | 'not_configured'
  | 'invalid_config';

export type CloudSyncStatus = {
  readonly configured: boolean;
  readonly state: CloudSyncState;
  readonly command: 'wl sync';
  readonly syncUrl?: string;
  readonly tokenSource?: 'env' | 'config';
  readonly autoSync?: boolean;
  readonly error?: string;
};

export type CloudOptions = {
  readonly open?: boolean;
  readonly json?: boolean;
};

export type CloudInfo = {
  readonly tier: 'cloud';
  readonly status: 'waitlist';
  readonly waitlistUrl: string;
  readonly localTier: string;
  readonly features: readonly string[];
  readonly sync: CloudSyncStatus;
  readonly openedInBrowser: boolean;
};

export type CloudDeps = OpenBrowserOptions & {
  readonly openBrowser?: (url: string, options?: OpenBrowserOptions) => boolean;
};

export const CLOUD_HELP = [
  'Usage: worklog cloud [options]',
  '       wl cloud [options]',
  '',
  'Show cross-device sync configuration status and Phase 2 WorkLog Cloud & Team waitlist info.',
  '',
  'Options:',
  '      --open  Open the waitlist URL in your default browser',
  '      --json  Output structured JSON',
  '  -h, --help  Show this help',
  '',
  'To sync now with a worklog-sync server, configure WORKLOG_SYNC_URL and WORKLOG_SYNC_TOKEN and run "wl sync".',
  `Override the waitlist URL with ${WORKLOG_CLOUD_URL_ENV}.`,
].join('\n');

const CLOUD_FLAG_OPTIONS = {
  open: { type: 'boolean' },
  json: { type: 'boolean' },
} as const;

export const cloudOptionsFromValues = (values: ParsedArgs['values']): CloudOptions => {
  const open = booleanOption(values, 'open');
  const json = booleanOption(values, 'json');
  return {
    ...(open === undefined ? {} : { open }),
    ...(json === undefined ? {} : { json }),
  };
};

/** Resolves the Cloud waitlist URL from WORKLOG_CLOUD_URL or the built-in default. */
export const resolveCloudWaitlistUrl = (
  env: Readonly<Record<string, string | undefined>>,
): string => {
  const raw = env[WORKLOG_CLOUD_URL_ENV]?.trim();
  if (raw === undefined || raw === '') {
    return WORKLOG_CLOUD_WAITLIST_URL;
  }
  if (/[\u0000-\u001F\u007F\s]/.test(raw)) {
    throw new UsageError(`${WORKLOG_CLOUD_URL_ENV} must not contain whitespace or control characters.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch (error) {
    throw new UsageError(`${WORKLOG_CLOUD_URL_ENV} must be a valid http(s) URL.`, { cause: error });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new UsageError(`${WORKLOG_CLOUD_URL_ENV} must use http or https.`);
  }
  return parsed.toString();
};

const inspectSyncStatus = (
  ctx: Pick<CommandContext, 'env'> & Partial<Pick<CommandContext, 'loadConfig'>>,
): CloudSyncStatus => {
  if (ctx.loadConfig === undefined) {
    return { configured: false, state: 'not_configured', command: 'wl sync' };
  }
  let config;
  try {
    config = ctx.loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      return {
        configured: false,
        state: 'invalid_config',
        command: 'wl sync',
        error: error.message,
      };
    }
    throw error;
  }
  const hasUrl = config.syncUrl !== undefined;
  const hasToken = config.syncToken !== undefined;
  const tokenSource = config.syncTokenFromRc === true ? 'config' : 'env';
  if (hasUrl && hasToken) {
    return {
      configured: true,
      state: 'configured',
      command: 'wl sync',
      syncUrl: config.syncUrl,
      tokenSource,
      autoSync: isAutoSyncEnabled(config, ctx.env),
    };
  }
  if (hasUrl) {
    return {
      configured: false,
      state: 'missing_token',
      command: 'wl sync',
      syncUrl: config.syncUrl,
    };
  }
  if (hasToken) {
    return {
      configured: false,
      state: 'missing_url',
      command: 'wl sync',
      tokenSource,
    };
  }
  return { configured: false, state: 'not_configured', command: 'wl sync' };
};

const formatSyncLines = (
  sync: CloudSyncStatus,
  env?: Readonly<Record<string, string | undefined>>,
): readonly string[] => {
  const tokenLabel = sync.tokenSource === 'env'
    ? 'env'
    : (env?.WORKLOG_CONFIG?.trim() ?? '') !== '' ? 'config file' : '~/.worklogrc';
  switch (sync.state) {
    case 'configured':
      return [
        `  Status: Configured (${sync.syncUrl}, token via ${tokenLabel})`,
        sync.autoSync === false
          ? '  Auto-sync: Off (manual wl sync only)'
          : '  Auto-sync: On (push on writes, pull every 5m)',
        '  Run "wl sync" to push and pull with your worklog-sync server.',
      ];
    case 'missing_token':
      return [
        `  Status: Incomplete (${sync.syncUrl} is set, but syncToken is missing)`,
        '  Set WORKLOG_SYNC_TOKEN (or syncToken in ~/.worklogrc), then run "wl sync".',
      ];
    case 'missing_url':
      return [
        `  Status: Incomplete (token is set via ${tokenLabel}, but syncUrl is missing)`,
        '  Set WORKLOG_SYNC_URL (or syncUrl in ~/.worklogrc), then run "wl sync".',
      ];
    case 'invalid_config':
      return [
        `  Status: Invalid config (${sync.error})`,
        '  Fix your sync settings, then run "wl sync".',
      ];
    case 'not_configured':
      return [
        '  Status: Not configured',
        '  Set WORKLOG_SYNC_URL and WORKLOG_SYNC_TOKEN (or syncUrl / syncToken in ~/.worklogrc), then run "wl sync".',
      ];
  }
};

/** Formats the human-readable sync status and WorkLog Cloud waitlist summary. */
export const formatCloudOverview = (
  info: CloudInfo,
  requestedOpen = false,
  env?: Readonly<Record<string, string | undefined>>,
): string => {
  const lines = [
    'WorkLog Cloud & Team (Phase 2 — Waitlist)',
    '',
    'Cross-device sync (available now via "wl sync"):',
    ...formatSyncLines(info.sync, env),
    '',
    'Upcoming managed Cloud & Team capabilities:',
    ...info.features.map((feature) => `  - ${feature}`),
    '',
    info.localTier,
    '',
    `Join the waitlist: ${info.waitlistUrl}`,
  ];
  if (requestedOpen && !info.openedInBrowser) {
    lines.push('Could not open browser automatically; visit the URL above.');
  }
  return lines.join('\n');
};

export const runCloudCommand = (
  ctx: Pick<CommandContext, 'env' | 'io'> & Partial<Pick<CommandContext, 'loadConfig'>>,
  options: CloudOptions,
  deps: CloudDeps = {},
): CloudInfo => {
  const env = deps.env ?? ctx.env;
  const waitlistUrl = resolveCloudWaitlistUrl(env);
  const sync = inspectSyncStatus(ctx);
  const requestedOpen = options.open === true;
  const opener = deps.openBrowser ?? openUrlInBrowser;
  const openedInBrowser = requestedOpen
    ? opener(waitlistUrl, {
        env,
        ...(deps.platform === undefined ? {} : { platform: deps.platform }),
        ...(deps.spawnImpl === undefined ? {} : { spawnImpl: deps.spawnImpl }),
      })
    : false;

  const info: CloudInfo = {
    tier: 'cloud',
    status: 'waitlist',
    waitlistUrl,
    localTier: LOCAL_TIER_NOTE,
    features: CLOUD_FEATURES,
    sync,
    openedInBrowser,
  };

  if (options.json === true) {
    ctx.io.stdout(JSON.stringify(info, null, 2));
  } else {
    ctx.io.stdout(formatCloudOverview(info, requestedOpen, env));
  }
  return info;
};

export const handler: CommandHandler = {
  help: CLOUD_HELP,
  options: CLOUD_FLAG_OPTIONS,
  allowPositionals: false,
  async run(ctx, { values }) {
    const options = cloudOptionsFromValues(values);
    runCloudCommand(ctx, options);
  },
};
