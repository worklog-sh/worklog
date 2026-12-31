import { describe, expect, it, vi } from 'vitest';
import { ConfigError, type WorkLogConfig } from '../../../core/index.js';
import {
  CLOUD_FEATURES,
  LOCAL_TIER_NOTE,
  WORKLOG_CLOUD_URL_ENV,
  WORKLOG_CLOUD_WAITLIST_URL,
  cloudOptionsFromValues,
  resolveCloudWaitlistUrl,
  runCloudCommand,
} from '../cloud.js';
import { UsageError } from '../io.js';

const baseConfig = (overrides: Partial<WorkLogConfig> = {}): WorkLogConfig => ({
  dbPath: '/tmp/worklog.db',
  archiveAfterDays: 14,
  telemetryEnabled: false,
  updateCheckEnabled: false,
  mcpUpdateNotice: false,
  starPromptEnabled: false,
  redact: true,
  ...overrides,
});

describe('worklog cloud', () => {
  it('prints Phase 2 Cloud overview, local free-tier note, and default waitlist URL', () => {
    const out: string[] = [];
    const openBrowser = vi.fn(() => true);

    const info = runCloudCommand(
      { env: {}, io: { stdout: (line) => out.push(line), stderr: () => {} } },
      {},
      { openBrowser },
    );

    expect(info).toEqual({
      tier: 'cloud',
      status: 'waitlist',
      waitlistUrl: WORKLOG_CLOUD_WAITLIST_URL,
      localTier: LOCAL_TIER_NOTE,
      features: CLOUD_FEATURES,
      sync: { configured: false, state: 'not_configured', command: 'wl sync' },
      openedInBrowser: false,
    });
    expect(openBrowser).not.toHaveBeenCalled();

    const output = out.join('\n');
    expect(output).toContain('WorkLog Cloud & Team');
    expect(output).toContain('Cross-device sync');
    expect(output).toContain('wl sync');
    expect(output).toContain('Shared team memory');
    expect(output).toContain('Slack, Linear, and GitHub rollups');
    expect(output).toContain('100% free, open-source');
    expect(output).toContain(WORKLOG_CLOUD_WAITLIST_URL);
  });

  it('outputs structured JSON with --json and respects WORKLOG_CLOUD_URL override', () => {
    const out: string[] = [];
    const customUrl = 'https://waitlist.example.test/early-access';

    runCloudCommand(
      { env: { [WORKLOG_CLOUD_URL_ENV]: customUrl }, io: { stdout: (line) => out.push(line), stderr: () => {} } },
      cloudOptionsFromValues({ json: true }),
    );

    expect(JSON.parse(out.join('\n'))).toEqual({
      tier: 'cloud',
      status: 'waitlist',
      waitlistUrl: customUrl,
      localTier: LOCAL_TIER_NOTE,
      features: CLOUD_FEATURES,
      sync: { configured: false, state: 'not_configured', command: 'wl sync' },
      openedInBrowser: false,
    });
  });

  it('reports live sync configuration states without exposing syncToken', () => {
    const secret = 'wl_sync_super_secret_token_value';
    const syncUrl = 'https://sync.example.test';

    const envOut: string[] = [];
    const envInfo = runCloudCommand(
      {
        env: {},
        io: { stdout: (line) => envOut.push(line), stderr: () => {} },
        loadConfig: () => baseConfig({ syncUrl, syncToken: secret }),
      },
      {},
    );
    expect(envInfo.sync).toEqual({
      configured: true,
      state: 'configured',
      command: 'wl sync',
      syncUrl,
      tokenSource: 'env',
      autoSync: true,
    });
    expect(envOut.join('\n')).toContain(`Configured (${syncUrl}, token via env)`);
    expect(envOut.join('\n')).toContain('Auto-sync: On (push on writes, pull every 5m)');
    expect(envOut.join('\n')).toContain('Run "wl sync"');
    expect(envOut.join('\n')).not.toContain(secret);

    const rcOut: string[] = [];
    const rcInfo = runCloudCommand(
      {
        env: {},
        io: { stdout: (line) => rcOut.push(line), stderr: () => {} },
        loadConfig: () => baseConfig({ syncUrl, syncToken: secret, syncTokenFromRc: true, autoSync: false }),
      },
      {},
    );
    expect(rcInfo.sync).toEqual({
      configured: true,
      state: 'configured',
      command: 'wl sync',
      syncUrl,
      tokenSource: 'config',
      autoSync: false,
    });
    expect(rcOut.join('\n')).toContain(`Configured (${syncUrl}, token via ~/.worklogrc)`);
    expect(rcOut.join('\n')).toContain('Auto-sync: Off (manual wl sync only)');
    expect(rcOut.join('\n')).not.toContain(secret);

    const ciInfo = runCloudCommand(
      {
        env: { CI: 'true' },
        io: { stdout: () => {}, stderr: () => {} },
        loadConfig: () => baseConfig({ syncUrl, syncToken: secret }),
      },
      {},
    );
    expect(ciInfo.sync.autoSync).toBe(false);

    const memoryInfo = runCloudCommand(
      {
        env: {},
        io: { stdout: () => {}, stderr: () => {} },
        loadConfig: () => baseConfig({ dbPath: ':memory:', syncUrl, syncToken: secret }),
      },
      {},
    );
    expect(memoryInfo.sync.autoSync).toBe(false);

    const customRcOut: string[] = [];
    runCloudCommand(
      {
        env: { WORKLOG_CONFIG: '/tmp/custom.worklogrc' },
        io: { stdout: (line) => customRcOut.push(line), stderr: () => {} },
        loadConfig: () => baseConfig({ syncUrl, syncToken: secret, syncTokenFromRc: true }),
      },
      {},
    );
    expect(customRcOut.join('\n')).toContain(`Configured (${syncUrl}, token via config file)`);
    expect(customRcOut.join('\n')).not.toContain(secret);

    const missingTokenOut: string[] = [];
    const missingTokenInfo = runCloudCommand(
      {
        env: {},
        io: { stdout: (line) => missingTokenOut.push(line), stderr: () => {} },
        loadConfig: () => baseConfig({ syncUrl }),
      },
      { json: true },
    );
    expect(missingTokenInfo.sync).toEqual({
      configured: false,
      state: 'missing_token',
      command: 'wl sync',
      syncUrl,
    });
    expect(JSON.parse(missingTokenOut.join('\n')).sync).toEqual(missingTokenInfo.sync);

    const missingTokenText: string[] = [];
    runCloudCommand(
      {
        env: {},
        io: { stdout: (line) => missingTokenText.push(line), stderr: () => {} },
        loadConfig: () => baseConfig({ syncUrl }),
      },
      {},
    );
    expect(missingTokenText.join('\n')).toContain(`Incomplete (${syncUrl} is set, but syncToken is missing)`);

    const missingUrlOut: string[] = [];
    const missingUrlInfo = runCloudCommand(
      {
        env: {},
        io: { stdout: (line) => missingUrlOut.push(line), stderr: () => {} },
        loadConfig: () => baseConfig({ syncToken: secret, syncTokenFromRc: true }),
      },
      {},
    );
    expect(missingUrlInfo.sync).toEqual({
      configured: false,
      state: 'missing_url',
      command: 'wl sync',
      tokenSource: 'config',
    });
    expect(missingUrlOut.join('\n')).toContain('Incomplete (token is set via ~/.worklogrc, but syncUrl is missing)');
    expect(missingUrlOut.join('\n')).not.toContain(secret);

    const invalidOut: string[] = [];
    const invalidInfo = runCloudCommand(
      {
        env: {},
        io: { stdout: (line) => invalidOut.push(line), stderr: () => {} },
        loadConfig: () => {
          throw new ConfigError('WORKLOG_SYNC_URL: "syncUrl" must use http or https.', 'WORKLOG_SYNC_URL', 'syncUrl');
        },
      },
      {},
    );
    expect(invalidInfo.sync).toEqual({
      configured: false,
      state: 'invalid_config',
      command: 'wl sync',
      error: 'WORKLOG_SYNC_URL: "syncUrl" must use http or https.',
    });
    expect(invalidOut.join('\n')).toContain('Invalid config (WORKLOG_SYNC_URL: "syncUrl" must use http or https.)');
    expect(invalidOut.join('\n')).toContain('Fix your sync settings, then run "wl sync".');
  });

  it('opens the waitlist URL with --open and falls back cleanly when headless or spawn fails', () => {
    const outOpened: string[] = [];
    const openBrowser = vi.fn(() => true);
    const opened = runCloudCommand(
      { env: {}, io: { stdout: (line) => outOpened.push(line), stderr: () => {} } },
      { open: true },
      { openBrowser },
    );

    expect(openBrowser).toHaveBeenCalledOnce();
    expect(openBrowser).toHaveBeenCalledWith(WORKLOG_CLOUD_WAITLIST_URL, { env: {} });
    expect(opened.openedInBrowser).toBe(true);
    expect(outOpened.join('\n')).not.toContain('Could not open browser');

    const outHeadless: string[] = [];
    const headless = runCloudCommand(
      { env: { CI: 'true' }, io: { stdout: (line) => outHeadless.push(line), stderr: () => {} } },
      { open: true },
      { platform: 'darwin' },
    );
    expect(headless.openedInBrowser).toBe(false);
    expect(outHeadless.join('\n')).toContain('Could not open browser automatically');
    expect(outHeadless.join('\n')).toContain(WORKLOG_CLOUD_WAITLIST_URL);

    const outJson: string[] = [];
    const throwingSpawn = vi.fn(() => {
      throw new Error('ENOENT');
    });
    runCloudCommand(
      { env: {}, io: { stdout: (line) => outJson.push(line), stderr: () => {} } },
      { open: true, json: true },
      { platform: 'darwin', spawnImpl: throwingSpawn },
    );
    expect(JSON.parse(outJson.join('\n'))).toMatchObject({
      waitlistUrl: WORKLOG_CLOUD_WAITLIST_URL,
      openedInBrowser: false,
    });
  });

  it('rejects invalid or non-http(s) WORKLOG_CLOUD_URL values', () => {
    expect(resolveCloudWaitlistUrl({})).toBe(WORKLOG_CLOUD_WAITLIST_URL);
    expect(resolveCloudWaitlistUrl({ [WORKLOG_CLOUD_URL_ENV]: '   ' })).toBe(WORKLOG_CLOUD_WAITLIST_URL);
    expect(resolveCloudWaitlistUrl({ [WORKLOG_CLOUD_URL_ENV]: 'https://worklog.sh/waitlist' })).toBe('https://worklog.sh/waitlist');
    expect(() => resolveCloudWaitlistUrl({ [WORKLOG_CLOUD_URL_ENV]: 'not-a-url' })).toThrow(UsageError);
    expect(() => resolveCloudWaitlistUrl({ [WORKLOG_CLOUD_URL_ENV]: 'file:///etc/passwd' })).toThrow(UsageError);
    expect(() => resolveCloudWaitlistUrl({ [WORKLOG_CLOUD_URL_ENV]: 'https://worklog.sh/cloud\nfoo' })).toThrow(UsageError);
    expect(() => resolveCloudWaitlistUrl({ [WORKLOG_CLOUD_URL_ENV]: 'https://worklog.sh/cloud extra' })).toThrow(UsageError);
  });
});
