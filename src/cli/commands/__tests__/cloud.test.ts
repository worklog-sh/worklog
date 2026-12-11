import { describe, expect, it, vi } from 'vitest';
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
      openedInBrowser: false,
    });
    expect(openBrowser).not.toHaveBeenCalled();

    const output = out.join('\n');
    expect(output).toContain('WorkLog Cloud & Team');
    expect(output).toContain('Cross-device sync');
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
      openedInBrowser: false,
    });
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
