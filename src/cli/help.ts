import type { CommandEntry } from './types.js';

export const globalHelp = (commands: readonly CommandEntry[]): string => {
  const width = Math.max(...commands.map((entry) => entry.usage.length)) + 3;
  const rows = commands.map((entry) => `  ${entry.usage.padEnd(width)}${entry.summary}`);
  return [
    'Usage: worklog <command> [options]',
    '       wl "<note>" [-p project] [-s status] [-n next] [-t thread]',
    '',
    'Commands:',
    ...rows,
    '',
    'Options:',
    '  -h, --help     Show help (also: worklog <command> --help)',
    '  -v, --version  Show version',
    '',
    'Config: ~/.worklogrc (JSON) or WORKLOG_* environment variables.',
  ].join('\n');
};
