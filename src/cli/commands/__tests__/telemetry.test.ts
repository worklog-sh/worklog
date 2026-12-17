import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../core/index.js';
import type { CommandContext } from '../../types.js';
import { UsageError } from '../io.js';
import { TELEMETRY_HELP, runTelemetryCommand } from '../telemetry.js';

const tempDirs: string[] = [];
const makeContext = (env: Record<string, string | undefined> = {}) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-cli-telemetry-'));
  tempDirs.push(homeDir);
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CommandContext = {
    argv: [],
    cwd: homeDir,
    env,
    homeDir,
    io: {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    },
    loadConfig: (overrides) => loadConfig({ env, homeDir, cwd: homeDir, overrides }),
    openApp: async () => {
      throw new Error('openApp should not be called by telemetry command');
    },
  };
  return { ctx, homeDir, out, err };
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('worklog telemetry command', () => {
  it('toggles telemetry off and on while preserving other ~/.worklogrc keys', () => {
    const { ctx, homeDir, out } = makeContext();
    const rcPath = path.join(homeDir, '.worklogrc');
    fs.writeFileSync(rcPath, JSON.stringify({ defaultProject: 'api' }));

    runTelemetryCommand(ctx, ['off']);
    expect(JSON.parse(fs.readFileSync(rcPath, 'utf8'))).toEqual({ defaultProject: 'api', telemetryEnabled: false });
    expect(out.at(-1)).toBe('Telemetry disabled.');

    runTelemetryCommand(ctx, ['status']);
    expect(out.at(-1)).toContain('Telemetry: disabled');
    expect(out.at(-1)).toContain('cliVersion');

    runTelemetryCommand(ctx, ['on']);
    expect(JSON.parse(fs.readFileSync(rcPath, 'utf8'))).toEqual({ defaultProject: 'api', telemetryEnabled: true });
    expect(out.at(-1)).toBe('Telemetry enabled.');
  });

  it('reports DO_NOT_TRACK override in status and on output', () => {
    const { ctx, out } = makeContext({ DO_NOT_TRACK: '1' });

    runTelemetryCommand(ctx, []);
    expect(out.at(-1)).toContain('DO_NOT_TRACK');

    runTelemetryCommand(ctx, ['on']);
    expect(out.at(-1)).toContain('DO_NOT_TRACK');
  });

  it('reports WORKLOG_TELEMETRY=1 override on telemetry off', () => {
    const { ctx, out } = makeContext({ WORKLOG_TELEMETRY: '1' });
    runTelemetryCommand(ctx, ['off']);
    expect(out.at(-1)).toContain('WORKLOG_TELEMETRY');
  });

  it('reports CI auto-opt-out in status, on output, and help text', () => {
    const { ctx, out } = makeContext({ CI: 'true' });

    runTelemetryCommand(ctx, []);
    expect(out.at(-1)).toContain('disabled in CI');

    runTelemetryCommand(ctx, ['on']);
    expect(out.at(-1)).toContain('disabled in CI');

    expect(TELEMETRY_HELP).toContain('CI=true');
    expect(TELEMETRY_HELP).toContain('GITHUB_ACTIONS=true');
  });

  it('rejects unknown actions with UsageError', () => {
    const { ctx } = makeContext();
    expect(() => runTelemetryCommand(ctx, ['invalid'])).toThrow(UsageError);
  });
});
