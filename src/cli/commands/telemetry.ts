import {
  TELEMETRY_FIELDS,
  evaluateTelemetryStatus,
  recordCliTelemetry,
  updateTelemetryPreference,
  type TelemetryStatus,
} from '../../core/index.js';
import type { CommandContext, CommandHandler, ParsedArgs } from '../types.js';
import { UsageError } from './io.js';

export type TelemetryAction = 'on' | 'off' | 'status';

export const TELEMETRY_HELP = [
  'Usage: worklog telemetry <on|off|status>',
  '',
  'Inspect or toggle anonymous CLI usage telemetry.',
  '',
  'Subcommands:',
  '  on      Enable anonymous telemetry in ~/.worklogrc',
  '  off     Disable anonymous telemetry in ~/.worklogrc',
  '  status  Show effective telemetry state and collected fields (default)',
  '',
  'Environment overrides:',
  '  DO_NOT_TRACK=1          Disable telemetry for this shell',
  '  WORKLOG_NO_TELEMETRY=1  Disable telemetry for this shell',
  '  WORKLOG_TELEMETRY=0|1   Override ~/.worklogrc for this shell',
  '',
  'Options:',
  '  -h, --help  Show this help',
].join('\n');

const ACTIONS: ReadonlySet<string> = new Set(['on', 'off', 'status']);

const REASON_LABELS: Record<TelemetryStatus['reason'], string> = {
  enabled: 'enabled',
  config_disabled: 'disabled via ~/.worklogrc (telemetryEnabled: false)',
  env_do_not_track: 'disabled via DO_NOT_TRACK',
  env_no_telemetry: 'disabled via WORKLOG_NO_TELEMETRY',
  env_telemetry_false: 'disabled via WORKLOG_TELEMETRY',
};

export const parseTelemetryAction = (positionals: readonly string[]): TelemetryAction => {
  if (positionals.length === 0) {
    return 'status';
  }
  if (positionals.length > 1 || !ACTIONS.has(positionals[0] ?? '')) {
    throw new UsageError('Usage: worklog telemetry <on|off|status>');
  }
  return positionals[0] as TelemetryAction;
};

export const formatTelemetryStatus = (status: TelemetryStatus): string => {
  const state = status.enabled ? 'enabled' : `disabled (${REASON_LABELS[status.reason]})`;
  return [
    `Telemetry: ${state}`,
    `Collected fields: ${TELEMETRY_FIELDS.join(', ')}`,
    'Never collected: repo names, project names, file paths, summaries, next_step, Git metadata, CLI flags, user IDs.',
  ].join('\n');
};

export const runTelemetryCommand = (ctx: CommandContext, positionals: readonly string[]): void => {
  const action = parseTelemetryAction(positionals);

  if (action === 'on' || action === 'off') {
    const enabled = action === 'on';
    updateTelemetryPreference(enabled, { env: ctx.env, homeDir: ctx.homeDir, cwd: ctx.cwd });
    const config = ctx.loadConfig();
    const status = evaluateTelemetryStatus(config, ctx.env, ctx.homeDir, ctx.cwd);
    if (enabled && !status.enabled) {
      ctx.io.stdout(`Telemetry enabled in config, but currently ${REASON_LABELS[status.reason]}.`);
      return;
    }
    ctx.io.stdout(`Telemetry ${enabled ? 'enabled' : 'disabled'}.`);
    return;
  }

  const config = ctx.loadConfig();
  const status = evaluateTelemetryStatus(config, ctx.env, ctx.homeDir, ctx.cwd);
  ctx.io.stdout(formatTelemetryStatus(status));
};

export const handler: CommandHandler = {
  help: TELEMETRY_HELP,
  options: {},
  allowPositionals: true,
  async run(ctx, args: ParsedArgs) {
    runTelemetryCommand(ctx, args.positionals);
  },
};

export { recordCliTelemetry };
