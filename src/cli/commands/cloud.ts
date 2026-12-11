import { openUrlInBrowser, type OpenBrowserOptions } from '../browser.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
import { booleanOption, UsageError } from './io.js';

export const WORKLOG_CLOUD_WAITLIST_URL = 'https://worklog.sh/cloud';
export const WORKLOG_CLOUD_URL_ENV = 'WORKLOG_CLOUD_URL';

export const CLOUD_FEATURES: readonly string[] = [
  'Cross-device sync for your local WorkLog history',
  'Shared team memory across engineers and their AI coding agents',
  'Automated Slack, Linear, and GitHub rollups',
];

export const LOCAL_TIER_NOTE =
  'Phase 1 local CLI and MCP server remain 100% free, open-source (Apache-2.0), and offline-first.';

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
  readonly openedInBrowser: boolean;
};

export type CloudDeps = OpenBrowserOptions & {
  readonly openBrowser?: (url: string, options?: OpenBrowserOptions) => boolean;
};

export const CLOUD_HELP = [
  'Usage: worklog cloud [options]',
  '       wl cloud [options]',
  '',
  'Show upcoming Phase 2 WorkLog Cloud & Team capabilities and waitlist link.',
  '',
  'Options:',
  '      --open  Open the waitlist URL in your default browser',
  '      --json  Output structured JSON',
  '  -h, --help  Show this help',
  '',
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

/** Formats the human-readable WorkLog Cloud waitlist summary. */
export const formatCloudOverview = (info: CloudInfo, requestedOpen = false): string => {
  const lines = [
    'WorkLog Cloud & Team (Phase 2 — Waitlist)',
    '',
    'Upcoming capabilities:',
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
  ctx: Pick<CommandContext, 'env' | 'io'>,
  options: CloudOptions,
  deps: CloudDeps = {},
): CloudInfo => {
  const env = deps.env ?? ctx.env;
  const waitlistUrl = resolveCloudWaitlistUrl(env);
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
    openedInBrowser,
  };

  if (options.json === true) {
    ctx.io.stdout(JSON.stringify(info, null, 2));
  } else {
    ctx.io.stdout(formatCloudOverview(info, requestedOpen));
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
