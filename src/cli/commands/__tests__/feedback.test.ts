import { describe, expect, it, vi } from 'vitest';
import { browserLaunchSpec, isHeadlessEnv, openUrlInBrowser } from '../../browser.js';
import {
  FEEDBACK_ISSUES_URL,
  buildFeedbackUrl,
  feedbackOptionsFromValues,
  runFeedbackCommand,
} from '../feedback.js';
import { UsageError } from '../io.js';

const META = {
  cliVersion: '0.1.0',
  platform: 'darwin' as const,
  arch: 'arm64',
  nodeVersion: 'v22.15.0',
};

describe('worklog feedback', () => {
  it('builds a properly URL-encoded GitHub issue URL with only non-sensitive metadata', () => {
    const url = buildFeedbackUrl({ title: 'Crash on recap --days 7', bug: true }, META);
    const parsed = new URL(url);

    expect(`${parsed.origin}${parsed.pathname}`).toBe(FEEDBACK_ISSUES_URL);
    expect(parsed.searchParams.get('title')).toBe('Crash on recap --days 7');
    expect(parsed.searchParams.get('labels')).toBe('bug');
    const body = parsed.searchParams.get('body') ?? '';
    expect(body).toContain('CLI Version: 0.1.0');
    expect(body).toContain('OS / Arch: darwin/arm64');
    expect(body).toContain('Node Version: v22.15.0');
    expect(body).toContain('## Description');
    expect(body).toContain('## Steps to Reproduce');
  });

  it('supports --feature label and rejects --bug + --feature together', () => {
    const url = buildFeedbackUrl({ feature: true }, META);
    expect(new URL(url).searchParams.get('labels')).toBe('enhancement');
    expect(() => feedbackOptionsFromValues({ bug: true, feature: true })).toThrow(UsageError);
  });

  it('prints URL and skips browser launch when --no-open is passed', () => {
    const out: string[] = [];
    const openBrowser = vi.fn(() => true);
    const url = runFeedbackCommand(
      { env: {}, io: { stdout: (l) => out.push(l), stderr: () => {} } },
      { noOpen: true, bug: true },
      { metadata: META, openBrowser },
    );

    expect(out).toEqual([url]);
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it('falls back gracefully when headless or when browser spawn throws', () => {
    expect(isHeadlessEnv({ CI: 'true' }, 'darwin')).toBe(true);
    expect(isHeadlessEnv({ SSH_TTY: '/dev/pts/0' }, 'darwin')).toBe(true);
    expect(isHeadlessEnv({}, 'linux')).toBe(true);
    expect(isHeadlessEnv({ DISPLAY: ':0' }, 'linux')).toBe(false);

    expect(browserLaunchSpec('https://example.test', 'darwin')).toEqual({ command: 'open', args: ['https://example.test'] });
    expect(browserLaunchSpec('https://example.test', 'linux')).toEqual({ command: 'xdg-open', args: ['https://example.test'] });
    expect(browserLaunchSpec('https://example.test', 'win32')).toEqual({
      command: 'rundll32',
      args: ['url.dll,FileProtocolHandler', 'https://example.test'],
    });

    const throwingSpawn = vi.fn(() => {
      throw new Error('ENOENT');
    });
    expect(openUrlInBrowser('https://example.test', { env: {}, platform: 'darwin', spawnImpl: throwingSpawn })).toBe(false);

    const mockSpawn = vi.fn();
    expect(openUrlInBrowser('file:///etc/passwd', { env: {}, platform: 'darwin', spawnImpl: mockSpawn })).toBe(false);
    expect(openUrlInBrowser('javascript:alert(1)', { env: {}, platform: 'darwin', spawnImpl: mockSpawn })).toBe(false);
    expect(openUrlInBrowser('https://example.test\n--bad', { env: {}, platform: 'darwin', spawnImpl: mockSpawn })).toBe(false);
    expect(mockSpawn).not.toHaveBeenCalled();

    const out: string[] = [];
    const url = runFeedbackCommand(
      { env: {}, io: { stdout: (l) => out.push(l), stderr: () => {} } },
      {},
      { metadata: META, platform: 'darwin', spawnImpl: throwingSpawn },
    );
    expect(out).toEqual([url]);
  });
});
