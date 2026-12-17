import { describe, expect, it } from 'vitest';
import {
  detectInstallContext,
  formatCliUpdateNotice,
  formatMcpUpdateHint,
  shouldSuppressCli,
  shouldSuppressMcp,
} from '../../src/core/updates/index.js';

describe('updates/guards', () => {
  it('allows interactive CLI and non-TTY MCP by default', () => {
    expect(shouldSuppressCli({ command: 'daily', env: {}, isStderrTTY: true })).toBe(false);
    expect(shouldSuppressMcp({ env: {} })).toBe(false);
  });

  it('suppresses CLI on mcp command and non-TTY stderr unless WORKLOG_UPDATE_CHECK_FORCE=1', () => {
    expect(shouldSuppressCli({ command: 'mcp', env: {}, isStderrTTY: true })).toBe(true);
    expect(shouldSuppressCli({ command: 'daily', env: {}, isStderrTTY: false })).toBe(true);
    expect(
      shouldSuppressCli({ command: 'daily', env: { WORKLOG_UPDATE_CHECK_FORCE: '1' }, isStderrTTY: false }),
    ).toBe(false);
    // Explicit opt-outs still win over WORKLOG_UPDATE_CHECK_FORCE=1.
    expect(
      shouldSuppressCli({
        command: 'daily',
        env: { WORKLOG_UPDATE_CHECK_FORCE: '1', NO_UPDATE_NOTIFIER: '1' },
        isStderrTTY: false,
      }),
    ).toBe(true);
  });

  it('honors shared opt-outs across both CLI and MCP', () => {
    const optOutEnvs: Array<Record<string, string>> = [
      { WORKLOG_SOURCE: 'git-hook' },
      { NO_UPDATE_NOTIFIER: '1' },
      { NO_UPDATE_NOTIFIER: 'true' },
      { NO_UPDATE_NOTIFIER: 'yes' },
      { WORKLOG_NO_UPDATE_NOTIFIER: '1' },
      { WORKLOG_NO_UPDATE_NOTIFIER: 'TRUE' },
      { WORKLOG_NO_UPDATE_NOTIFIER: 'yes' },
      { CI: 'true' },
      { CI: '1' },
      { CI: 'github' },
      { DO_NOT_TRACK: '1' },
      { DO_NOT_TRACK: 'true' },
    ];

    for (const env of optOutEnvs) {
      expect(shouldSuppressCli({ command: 'daily', env, isStderrTTY: true })).toBe(true);
      expect(shouldSuppressMcp({ env })).toBe(true);
    }

    expect(shouldSuppressCli({ command: 'daily', env: {}, isStderrTTY: true, updateCheckEnabled: false })).toBe(true);
    expect(shouldSuppressMcp({ env: {}, updateCheckEnabled: false })).toBe(true);
  });

  it('suppresses MCP only when mcpUpdateNotice is false and does not suppress on CI=false/0/empty', () => {
    expect(shouldSuppressMcp({ env: {}, mcpUpdateNotice: false })).toBe(true);
    expect(shouldSuppressCli({ command: 'daily', env: {}, isStderrTTY: true })).toBe(false);

    for (const ciValue of ['', '0', 'false', 'FALSE']) {
      expect(shouldSuppressCli({ command: 'daily', env: { CI: ciValue }, isStderrTTY: true })).toBe(false);
      expect(shouldSuppressMcp({ env: { CI: ciValue } })).toBe(false);
    }
  });

  it('detects npm, pnpm, bun, and npx install contexts and formats CLI and MCP notices', () => {
    expect(detectInstallContext('/Users/dev/.npm/_npx/1234/node_modules/.bin/worklog', {})).toBe('npx');
    expect(detectInstallContext('C:\\Users\\dev\\_npx\\1234\\worklog.js', {})).toBe('npx');
    expect(detectInstallContext('/usr/local/bin/worklog', { npm_command: 'exec' })).toBe('npx');
    expect(detectInstallContext('/Users/dev/Library/pnpm/global/5/node_modules/.bin/worklog', {})).toBe('pnpm');
    expect(detectInstallContext('/opt/pnpm-home/worklog', { PNPM_HOME: '/opt/pnpm-home' })).toBe('pnpm');
    expect(detectInstallContext('/opt/pnpm-home-other/worklog', { PNPM_HOME: '/opt/pnpm-home' })).toBe('npm');
    expect(detectInstallContext('/usr/local/bin/worklog', { npm_config_user_agent: 'pnpm/9.0.0' })).toBe('pnpm');
    expect(detectInstallContext('/Users/dev/.bun/install/global/node_modules/.bin/worklog', {})).toBe('bun');
    expect(detectInstallContext('/usr/local/bin/worklog', { npm_config_user_agent: 'bun/1.1.0' })).toBe('bun');
    expect(detectInstallContext('/usr/local/lib/node_modules/@worklog-sh/worklog/dist/bin.js', {})).toBe('npm');

    expect(
      formatCliUpdateNotice({
        currentVersion: '0.1.0',
        latestVersion: '0.1.1',
        packageName: '@worklog-sh/worklog',
        argv1: '/usr/local/lib/node_modules/@worklog-sh/worklog/dist/bin.js',
        env: {},
      }),
    ).toBe('Update available: 0.1.0 → 0.1.1. Run `npm install -g @worklog-sh/worklog@latest` to update.');

    const npxHint = formatMcpUpdateHint({
      currentVersion: '0.1.0',
      latestVersion: '0.1.1',
      packageName: '@worklog-sh/worklog',
      argv1: '/tmp/_npx/abc/node_modules/@worklog-sh/worklog/dist/bin.js',
      env: {},
    });
    expect(npxHint.command).toBe('npx @worklog-sh/worklog@latest mcp');
    expect(npxHint.note).toContain('Update your MCP config command');

    const pnpmHint = formatMcpUpdateHint({
      currentVersion: '0.1.0',
      latestVersion: '0.1.1',
      packageName: '@worklog-sh/worklog',
      argv1: '/Users/dev/.pnpm/global/worklog',
      env: {},
    });
    expect(pnpmHint.command).toBe('pnpm add -g @worklog-sh/worklog@latest');
    expect(pnpmHint.note).not.toContain('Update your MCP config command');
  });
});
