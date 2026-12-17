import { describe, expect, it } from 'vitest';
import {
  MAX_VERSION_LENGTH,
  compareSemver,
  isNewerVersion,
  isValidPackageName,
  isValidSemver,
} from '../../src/core/updates/semver.js';

describe('updates/semver', () => {
  it('orders stable and pre-release versions per SemVer 2.0.0', () => {
    expect(isNewerVersion('0.1.1', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.1.10', '0.1.9')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('0.1.1', '0.1.1-rc.1')).toBe(true);
    expect(isNewerVersion('0.1.1-rc.2', '0.1.1-rc.1')).toBe(true);
    expect(isNewerVersion('0.1.1-rc.10', '0.1.1-rc.2')).toBe(true);
    expect(isNewerVersion('0.1.1-beta', '0.1.1-alpha')).toBe(true);
    expect(isNewerVersion('0.1.1-alpha.1', '0.1.1-alpha')).toBe(true);
    expect(isNewerVersion('0.1.1-alpha', '0.1.1-1')).toBe(true);
    expect(isNewerVersion('0.1.1-9007199254740993', '0.1.1-9007199254740992')).toBe(true);

    // Equal, older, and build-metadata-only differences return false.
    expect(isNewerVersion('0.1.1', '0.1.1')).toBe(false);
    expect(isNewerVersion('0.1.0', '0.1.1')).toBe(false);
    expect(isNewerVersion('0.1.1-rc.1', '0.1.1')).toBe(false);
    expect(isNewerVersion('0.1.1+build.2', '0.1.1+build.1')).toBe(false);
    expect(compareSemver('0.1.1+meta.a', '0.1.1+meta.b')).toBe(0);
  });

  it('rejects ANSI escapes, newlines, backticks, malformed prereleases, and >64-char versions', () => {
    const invalid = [
      '',
      '0.1',
      'v0.1.1',
      '0.1.1\u001b[31m',
      '\u001b]0;pwn\u00070.1.1',
      '0.1.1\nrm -rf /',
      '0.1.1`whoami`',
      '0.1.1; echo hi',
      '0.1.1-',
      '0.1.1-alpha..1',
      '01.0.0',
      '1.02.0',
      '1.0.0-01',
      '1.0.0+.',
      '1.0.0+a..b',
      '1.0.0+a.',
      `0.1.1-${'a'.repeat(MAX_VERSION_LENGTH)}`,
      null,
      123,
    ];

    for (const candidate of invalid) {
      expect(isValidSemver(candidate)).toBe(false);
      if (typeof candidate === 'string') {
        expect(isNewerVersion(candidate, '0.1.0')).toBe(false);
        expect(isNewerVersion('0.2.0', candidate)).toBe(false);
      }
    }

    const exactLimit = `1.0.0-${'a'.repeat(MAX_VERSION_LENGTH - 6)}`;
    expect(exactLimit).toHaveLength(MAX_VERSION_LENGTH);
    expect(isValidSemver(exactLimit)).toBe(true);
  });

  it('validates unscoped and @scope/name package names and rejects unsafe names', () => {
    expect(isValidPackageName('worklog')).toBe(true);
    expect(isValidPackageName('@worklog-sh/worklog')).toBe(true);
    expect(isValidPackageName('@my-org/pkg.name_1~2')).toBe(true);

    const invalid = [
      '',
      'WorkLog',
      '@scope',
      '@scope/',
      '../worklog',
      '@scope/../../etc/passwd',
      'worklog/extra',
      'worklog?foo=bar',
      'worklog#hash',
      'work log',
      'a'.repeat(215),
      null,
    ];
    for (const candidate of invalid) {
      expect(isValidPackageName(candidate)).toBe(false);
    }
  });
});
