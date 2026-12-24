import { createInterface } from 'node:readline/promises';
import type { TelemetryAgent } from '../../core/index.js';
import {
  runInit,
  type InitOptions,
  type InitResult,
  type InitRuntime,
  type StepStatus,
  type WireStepResult,
} from '../../init/index.js';
import { optionalText } from '../project.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
import { renderInitStyled } from '../ui/index.js';
import { canPromptInContext, themeForCommand } from './io.js';

export const INIT_HELP = [
  'Usage: worklog init [options]',
  '       wl init [options]',
  '',
  'Detect Git and AI coding tools, clean up legacy WorkLog hooks, and idempotently wire config, DB, MCP, and skills.',
  '',
  'Options:',
  '  -y, --yes           Non-interactive mode; accept detected defaults without prompting',
  '      --dry-run       Show planned actions without writing any files or initializing the DB',
  '      --prompt        Print a copy-paste setup prompt for unsupported/custom agents (read-only)',
  '      --skip-mcp      Skip wiring MCP server configs (Cursor, Claude Code, VS Code Copilot, Copilot CLI, Antigravity)',
  '      --skip-skills   Skip wiring SKILL.md agent instructions (Copilot, Copilot CLI, Gemini, Antigravity, Cursor rules)',
  '      --json          Output machine-readable JSON',
  '      --db <path>     Database path for this run',
  '  -h, --help          Show this help',
].join('\n');

const STATUS_BADGE: Readonly<Record<StepStatus, string>> = {
  wired: '[wired]             ',
  already_configured: '[already configured]',
  removed: '[removed]           ',
  skipped: '[skipped]           ',
  warning: '[warning]           ',
};

const formatStepLine = (step: WireStepResult): string => {
  const badge = STATUS_BADGE[step.status];
  if (step.status === 'warning' || step.status === 'skipped') {
    return `  ${badge} ${step.target} — ${step.detail}`;
  }
  return `  ${badge} ${step.target}`;
};

/** Formats the human-readable init summary checklist and next-steps footer. */
export const formatInitSummary = (result: InitResult): string => {
  if (result.prompt !== undefined) {
    return result.prompt;
  }

  const header = result.cancelled
    ? 'WorkLog init cancelled — no files written.'
    : result.dryRun
      ? 'WorkLog init (dry-run — no files written)'
      : 'WorkLog init';

  const lines = [
    header,
    ...result.steps.map(formatStepLine),
  ];

  if (!result.cancelled) {
    lines.push(
      '',
      'Next steps:',
      '  wl start "my task"   # start a task thread',
      '  wl                   # live status        |  wl daily    # standup briefing',
      '  wl handoff           # agent handoff',
      '  wl init --prompt     # copy-paste setup prompt for other/unsupported agents',
    );
  }

  return lines.join('\n');
};

const defaultPromptConfirm = async (
  question: string,
  plannedSteps: readonly WireStepResult[],
): Promise<boolean> => {
  const preview = [
    'Planned WorkLog setup:',
    ...plannedSteps.map(formatStepLine),
    '',
  ].join('\n');
  process.stderr.write(`${preview}\n`);

  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question(question)).trim().toLowerCase();
    return answer === '' || answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
};

const toInitOptions = (values: ParsedArgs['values']): InitOptions => {
  const dbPath = optionalText(values, 'db');
  return {
    yes: values.yes === true,
    dryRun: values['dry-run'] === true,
    prompt: values.prompt === true,
    skipMcp: values['skip-mcp'] === true,
    skipSkills: values['skip-skills'] === true,
    ...(dbPath === undefined ? {} : { dbPath }),
  };
};

/** Executes `worklog init` with injectable runtime overrides for hermetic tests. */
export const runInitCommand = async (
  ctx: CommandContext,
  args: ParsedArgs,
  runtimeOverrides: Partial<InitRuntime> = {},
): Promise<InitResult> => {
  const options = toInitOptions(args.values);
  const asJson = args.values.json === true;
  const interactive = runtimeOverrides.isTty ?? (
    canPromptInContext(ctx, 'init', { json: asJson }) && ctx.isStderrTTY === true
  );
  const isTty = asJson || ctx.uiFlags?.plain === true ? false : interactive;

  const basePromptConfirm = runtimeOverrides.promptConfirm ?? defaultPromptConfirm;
  let promptWaitMs = 0;
  const timedPromptConfirm: NonNullable<InitRuntime['promptConfirm']> = async (question, plannedSteps) => {
    const promptStarted = performance.now();
    try {
      return await basePromptConfirm(question, plannedSteps);
    } finally {
      promptWaitMs += performance.now() - promptStarted;
    }
  };

  const runtime: InitRuntime = {
    cwd: ctx.cwd,
    homeDir: ctx.homeDir,
    env: ctx.env,
    loadConfig: ctx.loadConfig,
    openApp: ctx.openApp,
    ...runtimeOverrides,
    promptConfirm: timedPromptConfirm,
    isTty,
  };

  const startedAt = performance.now();
  const result = await runInit(runtime, options);
  const durationMs = Math.max(0, performance.now() - startedAt - promptWaitMs);

  if (asJson) {
    const payload = result.prompt !== undefined
      ? { prompt: result.prompt, detected: result.detected }
      : result;
    ctx.io.stdout(JSON.stringify(payload, null, 2));
  } else {
    const theme = themeForCommand(ctx, 'init', { json: asJson });
    ctx.io.stdout(theme.color ? renderInitStyled(result, durationMs, theme) : formatInitSummary(result));
  }

  return result;
};

/** Enum-only list of agents init set up; undefined for dry runs, prompts, cancels, or when wiring was skipped. */
export const initTelemetryAgents = (result: InitResult, options: InitOptions): TelemetryAgent[] | undefined => {
  if (result.dryRun || result.cancelled || result.prompt !== undefined
    || (options.skipMcp === true && options.skipSkills === true)) {
    return undefined;
  }
  const { detected } = result;
  const candidates: ReadonlyArray<readonly [boolean, TelemetryAgent]> = [
    [detected.claudeCode.detected, 'claude-code'],
    [detected.cursor.detected, 'cursor'],
    [detected.copilot.detected, 'vscode'],
    [detected.copilotCli.detected, 'copilot-cli'],
    [detected.gemini.detected && options.skipSkills !== true, 'gemini-cli'],
    [detected.antigravity.detected, 'antigravity'],
  ];
  return candidates.filter(([isDetected]) => isDetected).map(([, agent]) => agent);
};

export const handler: CommandHandler = {
  help: INIT_HELP,
  options: {
    yes: { type: 'boolean', short: 'y' },
    'dry-run': { type: 'boolean' },
    prompt: { type: 'boolean' },
    'skip-mcp': { type: 'boolean' },
    'skip-skills': { type: 'boolean' },
    json: { type: 'boolean' },
    db: { type: 'string' },
  },
  allowPositionals: false,

  async run(ctx, args) {
    const result = await runInitCommand(ctx, args);
    const agents = initTelemetryAgents(result, toInitOptions(args.values));
    return agents === undefined ? undefined : { telemetry: { agents } };
  },
};
