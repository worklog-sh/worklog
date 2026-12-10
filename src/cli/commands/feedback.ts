import { openUrlInBrowser, type OpenBrowserOptions } from '../browser.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
import { cliVersion } from '../version.js';
import { booleanOption, stringOption, UsageError } from './io.js';

export const FEEDBACK_ISSUES_URL = 'https://github.com/worklog-sh/worklog/issues/new';

export type FeedbackOptions = {
  readonly title?: string;
  readonly bug?: boolean;
  readonly feature?: boolean;
  readonly noOpen?: boolean;
};

export type FeedbackMetadata = {
  readonly cliVersion: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly nodeVersion: string;
};

export type FeedbackDeps = OpenBrowserOptions & {
  readonly metadata?: FeedbackMetadata;
  readonly openBrowser?: (url: string, options?: OpenBrowserOptions) => boolean;
};

export const FEEDBACK_HELP = [
  'Usage: worklog feedback [options]',
  '',
  'Open a pre-filled GitHub issue URL with non-sensitive environment metadata.',
  '',
  'Options:',
  '      --title <text>  Pre-fill the issue title',
  '      --bug           Tag the issue with the "bug" label',
  '      --feature       Tag the issue with the "enhancement" label',
  '      --no-open       Print the URL without opening a browser',
  '  -h, --help          Show this help',
].join('\n');

const FEEDBACK_FLAG_OPTIONS = {
  title: { type: 'string' },
  bug: { type: 'boolean' },
  feature: { type: 'boolean' },
  'no-open': { type: 'boolean' },
} as const;

export const feedbackOptionsFromValues = (values: ParsedArgs['values']): FeedbackOptions => {
  const title = stringOption(values, 'title');
  const bug = booleanOption(values, 'bug');
  const feature = booleanOption(values, 'feature');
  const noOpen = booleanOption(values, 'no-open');
  if (bug === true && feature === true) {
    throw new UsageError('Use either --bug or --feature, not both.');
  }
  return {
    ...(title === undefined ? {} : { title }),
    ...(bug === undefined ? {} : { bug }),
    ...(feature === undefined ? {} : { feature }),
    ...(noOpen === undefined ? {} : { noOpen }),
  };
};

/** Builds a pre-filled GitHub issue URL containing only non-sensitive runtime metadata. */
export const buildFeedbackUrl = (options: FeedbackOptions, metadata: FeedbackMetadata): string => {
  const params = new URLSearchParams();
  const trimmedTitle = options.title?.trim();
  if (trimmedTitle !== undefined && trimmedTitle !== '') {
    params.set('title', trimmedTitle);
  }
  if (options.bug === true) {
    params.set('labels', 'bug');
  } else if (options.feature === true) {
    params.set('labels', 'enhancement');
  }

  const body = [
    '## Environment',
    `- CLI Version: ${metadata.cliVersion}`,
    `- OS / Arch: ${metadata.platform}/${metadata.arch}`,
    `- Node Version: ${metadata.nodeVersion}`,
    '',
    '## Description',
    '',
    '## Steps to Reproduce',
    '',
  ].join('\n');
  params.set('body', body);

  return `${FEEDBACK_ISSUES_URL}?${params.toString()}`;
};

export const runFeedbackCommand = (
  ctx: Pick<CommandContext, 'env' | 'io'>,
  options: FeedbackOptions,
  deps: FeedbackDeps = {},
): string => {
  const metadata: FeedbackMetadata = deps.metadata ?? {
    cliVersion: cliVersion(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
  };
  const url = buildFeedbackUrl(options, metadata);
  ctx.io.stdout(url);

  if (options.noOpen !== true) {
    const opener = deps.openBrowser ?? openUrlInBrowser;
    opener(url, {
      env: deps.env ?? ctx.env,
      ...(deps.platform === undefined ? {} : { platform: deps.platform }),
      ...(deps.spawnImpl === undefined ? {} : { spawnImpl: deps.spawnImpl }),
    });
  }
  return url;
};

export const handler: CommandHandler = {
  help: FEEDBACK_HELP,
  options: FEEDBACK_FLAG_OPTIONS,
  allowPositionals: false,
  async run(ctx, { values }) {
    const options = feedbackOptionsFromValues(values);
    runFeedbackCommand(ctx, options);
  },
};
