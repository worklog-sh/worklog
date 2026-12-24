import fs from 'node:fs';
import path from 'node:path';
import { TELEMETRY_NOTICE_FILE, TELEMETRY_NOTICE_LINE } from './constants.js';

export type TelemetryNoticeOptions = {
  readonly command: string;
  readonly optedOut: boolean;
  readonly homeDir: string;
  readonly writeStderr: (line: string) => void;
};

export const noticeMarkerPath = (homeDir: string): string => {
  return path.join(homeDir, '.worklog', TELEMETRY_NOTICE_FILE);
};

/** Prints the one-line telemetry disclosure to stderr once; skipped on opt-out or MCP events. */
export const maybeShowTelemetryNotice = (options: TelemetryNoticeOptions): boolean => {
  if (options.optedOut || options.command === 'mcp' || options.command === 'mcp_tool') {
    return false;
  }

  const markerPath = noticeMarkerPath(options.homeDir);
  try {
    if (fs.existsSync(markerPath)) {
      return false;
    }
    options.writeStderr(TELEMETRY_NOTICE_LINE);
    fs.mkdirSync(path.dirname(markerPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(markerPath, '1\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
};
