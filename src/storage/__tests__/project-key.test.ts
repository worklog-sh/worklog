import { describe, expect, it } from 'vitest';
import { ValidationError } from '../errors.js';
import { isProjectKey, normalizeProjectKey, projectDisplayName, stripUrlCredentials } from '../project-key.js';

describe('normalizeProjectKey', () => {
  it.each([
    'worklog',
    'WorkLog',
    '  WorkLog  ',
    'WORKLOG',
    'worklog.git',
    'https://github.com/worklog-sh/worklog.git',
    'https://github.com/worklog-sh/WorkLog/',
    'ssh://git@github.com/worklog-sh/worklog.git',
    'git@github.com:worklog-sh/worklog.git',
    'C:\\Users\\dev\\Projects\\worklog',
    '/home/dev/projects/worklog/',
    'ｗｏｒｋｌｏｇ',
  ])('maps %j to the canonical key "worklog"', (raw) => {
    expect(normalizeProjectKey(raw)).toBe('worklog');
  });

  it.each([
    ['WorkLog CLI', 'worklog-cli'],
    ['worklog_cli', 'worklog-cli'],
    ['--Work..Log--', 'work-log'],
    ['https://example.test/repo.git?ref=main#readme', 'repo'],
  ])('collapses separators in %j to %j', (raw, expected) => {
    expect(normalizeProjectKey(raw)).toBe(expected);
  });

  it('caps keys at 64 characters without a trailing dash', () => {
    const key = normalizeProjectKey(`${'a'.repeat(63)}-b`);
    expect(key).toBe('a'.repeat(63));
    expect(isProjectKey(key)).toBe(true);
  });

  it.each(['', '   ', '---', '日本語'])('rejects %j', (raw) => {
    expect(() => normalizeProjectKey(raw)).toThrow(ValidationError);
  });

  it('is idempotent', () => {
    const key = normalizeProjectKey('git@github.com:Org/My_Repo.git');
    expect(normalizeProjectKey(key)).toBe(key);
  });
});

describe('stored project fields', () => {
  it('strips URL credentials but keeps the rest of the remote', () => {
    expect(stripUrlCredentials('https://user:token@github.com/a/b.git')).toBe('https://github.com/a/b.git');
    expect(stripUrlCredentials('git@github.com:a/b.git')).toBe('git@github.com:a/b.git');
  });

  it('reduces paths and remotes to a readable last segment', () => {
    expect(projectDisplayName(' WorkLog ', 'worklog')).toBe('WorkLog');
    expect(projectDisplayName('C:\\Users\\dev\\My App', 'my-app')).toBe('My App');
    expect(projectDisplayName('https://u:p@github.com/a/Repo.git', 'repo')).toBe('Repo');
    expect(projectDisplayName('   ', 'fallback')).toBe('fallback');
  });
});