import type { CommandEntry } from './types.js';
import { brandHeader, padEndVisible, type Theme } from './ui/index.js';

type CommandGroup = {
  readonly title: string;
  readonly names: readonly string[];
};

const COMMAND_GROUPS: readonly CommandGroup[] = [
  { title: 'Daily Flow', names: ['start', 'use', 'done', 'add'] },
  { title: 'Views & Context', names: ['status', 'daily', 'read', 'handoff', 'recap'] },
  { title: 'Setup & Meta', names: ['init', 'mcp', 'telemetry', 'feedback', 'cloud'] },
];

const formatCommandRow = (entry: CommandEntry, width: number, theme?: Theme): string => {
  const usage = theme?.color === true ? theme.accent(entry.usage) : entry.usage;
  return `  ${padEndVisible(usage, width)}${entry.summary}`;
};

const formatOptionRow = (flag: string, description: string, width: number, theme?: Theme): string => {
  const styledFlag = theme?.color === true ? theme.accent(flag) : flag;
  return `  ${padEndVisible(styledFlag, width)}${description}`;
};

export const globalHelp = (
  commands: readonly CommandEntry[],
  theme?: Theme,
  version?: string,
): string => {
  const styled = theme?.color === true;
  const byName = new Map(commands.map((entry) => [entry.name, entry]));
  const assigned = new Set<string>();
  const width = Math.max(...commands.map((entry) => entry.usage.length), 13) + 3;

  const sections: string[] = [];
  for (const group of COMMAND_GROUPS) {
    const entries = group.names
      .map((name) => byName.get(name))
      .filter((entry): entry is CommandEntry => entry !== undefined);
    if (entries.length === 0) {
      continue;
    }
    for (const entry of entries) {
      assigned.add(entry.name);
    }
    const heading = styled ? theme.bold(`${group.title}:`) : `${group.title}:`;
    sections.push(heading, ...entries.map((entry) => formatCommandRow(entry, width, theme)), '');
  }

  const remaining = commands.filter((entry) => !assigned.has(entry.name));
  if (remaining.length > 0) {
    const heading = styled ? theme.bold('Other:') : 'Other:';
    sections.push(heading, ...remaining.map((entry) => formatCommandRow(entry, width, theme)), '');
  }

  const optWidth = 15;
  const optionsHeading = styled ? theme.bold('Options:') : 'Options:';
  const configLine = 'Config: ~/.worklogrc (JSON) or WORKLOG_* environment variables.';

  return [
    ...(styled ? [brandHeader(theme, undefined, version), ''] : []),
    'Usage: worklog <command> [options]',
    '       wl                    Show live status (same as: wl status)',
    '       wl "<note>" [-p project] [-s status] [-n next] [-t thread]',
    '',
    ...sections,
    optionsHeading,
    formatOptionRow('-h, --help', 'Show help (also: worklog <command> --help)', optWidth, theme),
    formatOptionRow('-v, --version', 'Show version', optWidth, theme),
    formatOptionRow('--color', 'Force ANSI styling (ignored on mcp, --json, --jsonl)', optWidth, theme),
    formatOptionRow('--no-color', 'Disable ANSI color output', optWidth, theme),
    formatOptionRow('--plain', 'Plain ASCII output with no colors or prompts', optWidth, theme),
    '',
    styled ? theme.dim(configLine) : configLine,
  ].join('\n');
};
