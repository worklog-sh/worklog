import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, updateRcConfig, type LoadConfigOptions } from '../index.js';

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-config-'));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

const writeRc = (content: string): void => fs.writeFileSync(path.join(home, '.worklogrc'), content);

const load = (options: Partial<LoadConfigOptions> = {}) => {
  return loadConfig({ env: {}, homeDir: home, cwd: home, ...options });
};

const configError = (run: () => unknown): ConfigError => {
  try {
    run();
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a ConfigError');
};

describe('loadConfig', () => {
  it('uses defaults when no file or env is present', () => {
    expect(load()).toEqual({
      dbPath: path.join(home, '.worklog', 'log.db'),
      archiveAfterDays: 14,
      telemetryEnabled: true,
      updateCheckEnabled: true,
      mcpUpdateNotice: true,
      starPromptEnabled: true,
      redact: true,
    });
  });

  it('loads updateCheckEnabled, mcpUpdateNotice, and starPromptEnabled from ~/.worklogrc without affecting other keys', () => {
    writeRc(JSON.stringify({
      defaultProject: 'demo',
      updateCheckEnabled: false,
      mcpUpdateNotice: false,
      starPromptEnabled: false,
    }));
    expect(load()).toMatchObject({
      defaultProject: 'demo',
      telemetryEnabled: true,
      updateCheckEnabled: false,
      mcpUpdateNotice: false,
      starPromptEnabled: false,
    });
  });

  it('applies flags > env > rc > defaults per key', () => {
    writeRc(JSON.stringify({
      dbPath: '~/rc.db', defaultProject: 'From RC', archiveAfterDays: 30, telemetryEnabled: false,
    }));
    expect(load()).toMatchObject({
      dbPath: path.join(home, 'rc.db'), defaultProject: 'From RC', archiveAfterDays: 30, telemetryEnabled: false,
    });

    const env = {
      WORKLOG_DB_PATH: path.join(home, 'env.db'),
      WORKLOG_DEFAULT_PROJECT: 'from-env',
      WORKLOG_ARCHIVE_AFTER_DAYS: '7',
      WORKLOG_TELEMETRY: 'true',
    };
    expect(load({ env })).toMatchObject({
      dbPath: path.join(home, 'env.db'), defaultProject: 'from-env', archiveAfterDays: 7, telemetryEnabled: true,
    });

    expect(load({ env, cwd: path.join(home, 'sub'), overrides: { dbPath: 'flag.db' } }).dbPath)
      .toBe(path.join(home, 'sub', 'flag.db'));
  });

  it.each([['DO_NOT_TRACK'], ['WORKLOG_NO_TELEMETRY']])('%s=1 disables telemetry over every layer', (name) => {
    writeRc(JSON.stringify({ telemetryEnabled: true }));
    expect(load({ env: { [name]: '1', WORKLOG_TELEMETRY: '1' } }).telemetryEnabled).toBe(false);
  });

  it('treats empty env values as unset', () => {
    expect(load({ env: { WORKLOG_DB_PATH: '', WORKLOG_DEFAULT_PROJECT: ' ' } }))
      .toEqual(load());
  });

  it('reads WORKLOG_CONFIG instead of ~/.worklogrc and requires it to exist', () => {
    const custom = path.join(home, 'custom.json');
    fs.writeFileSync(custom, '\uFEFF{"archiveAfterDays": 3}');
    expect(load({ env: { WORKLOG_CONFIG: custom } }).archiveAfterDays).toBe(3);

    const error = configError(() => load({ env: { WORKLOG_CONFIG: path.join(home, 'missing.json') } }));
    expect(error.message).toBe('WORKLOG_CONFIG file was not found.');
  });

  it('reports malformed JSON by location without echoing content or paths', () => {
    writeRc('{\n  "dbPath": "secret-value",\n  oops\n}');
    const error = configError(() => load());
    expect(error.message).toMatch(/^~\/\.worklogrc is not valid JSON \(line 3, column \d+\)\.$/);
    expect(error.message).not.toContain('secret-value');
    expect(error.message).not.toContain(home);
  });

  it.each([
    ['[]', '~/.worklogrc must contain a JSON object.'],
    ['{"dbpath": "x"}', '~/.worklogrc: unknown key "dbpath". Did you mean "dbPath"?'],
    ['{"colour": 1}', '~/.worklogrc: unknown key "colour".'],
    ['{"dbPath": "relative.db"}', '~/.worklogrc: "dbPath" must be an absolute path or start with "~/".'],
    ['{"dbPath": 5}', '~/.worklogrc: "dbPath" must be a non-empty string.'],
    ['{"defaultProject": "!!!"}', '~/.worklogrc: "defaultProject" must contain at least one ASCII letter or digit.'],
    ['{"archiveAfterDays": 0}', '~/.worklogrc: "archiveAfterDays" must be an integer from 1 to 3650.'],
    ['{"archiveAfterDays": 2.5}', '~/.worklogrc: "archiveAfterDays" must be an integer from 1 to 3650.'],
    ['{"telemetryEnabled": "yes"}', '~/.worklogrc: "telemetryEnabled" must be true or false.'],
    ['{"updateCheckEnabled": "no"}', '~/.worklogrc: "updateCheckEnabled" must be true or false.'],
    ['{"mcpUpdateNotice": 0}', '~/.worklogrc: "mcpUpdateNotice" must be true or false.'],
    ['{"starPromptEnabled": "no"}', '~/.worklogrc: "starPromptEnabled" must be true or false.'],
    ['{"redact": false}', '~/.worklogrc: "redact" cannot be false; redaction is always on.'],
  ])('rejects %s', (content, message) => {
    writeRc(content);
    expect(configError(() => load()).message).toBe(message);
  });

  it('accepts redact: true and ignores $schema', () => {
    writeRc('{"$schema": "./schema.json", "redact": true}');
    expect(load().redact).toBe(true);
  });

  it.each([
    [{ WORKLOG_ARCHIVE_AFTER_DAYS: 'ten' }, 'WORKLOG_ARCHIVE_AFTER_DAYS: "archiveAfterDays" must be an integer from 1 to 3650.'],
    [{ WORKLOG_TELEMETRY: 'maybe' }, 'WORKLOG_TELEMETRY must be 1, 0, true, or false.'],
    [{ WORKLOG_DB_PATH: 'relative.db' }, 'WORKLOG_DB_PATH: "dbPath" must be an absolute path or start with "~/".'],
    [{ WORKLOG_SYNC_URL: 'ftp://example.com' }, 'WORKLOG_SYNC_URL: "syncUrl" must use http or https.'],
    [{ WORKLOG_SYNC_URL: 'https://user:pass@example.com' }, 'WORKLOG_SYNC_URL: "syncUrl" must not include embedded credentials.'],
    [{ WORKLOG_SYNC_TOKEN: 'bad token' }, 'WORKLOG_SYNC_TOKEN: "syncToken" must not contain whitespace or control characters.'],
  ])('rejects invalid env %o', (env, message) => {
    expect(configError(() => load({ env })).message).toBe(message);
  });

  it('loads and normalizes syncUrl and syncToken with env overriding rc', () => {
    writeRc(JSON.stringify({
      syncUrl: 'https://sync.example.com///',
      syncToken: 'wl_sync_rc_token_123456',
    }));
    expect(load()).toMatchObject({
      syncUrl: 'https://sync.example.com',
      syncToken: 'wl_sync_rc_token_123456',
      syncTokenFromRc: true,
    });

    const partialOverride = load({ env: { WORKLOG_SYNC_URL: 'http://127.0.0.1:8787/' } });
    expect(partialOverride.syncUrl).toBe('http://127.0.0.1:8787');
    expect(partialOverride.syncTokenFromRc).toBe(true);

    const overridden = load({
      env: {
        WORKLOG_SYNC_URL: 'http://127.0.0.1:8787/',
        WORKLOG_SYNC_TOKEN: 'wl_sync_env_token_123456',
      },
    });
    expect(overridden.syncUrl).toBe('http://127.0.0.1:8787');
    expect(overridden.syncToken).toBe('wl_sync_env_token_123456');
    expect(overridden.syncTokenFromRc).toBeUndefined();
  });

  it('rejects syncUrl query/fragment and rc secrets without echoing values', () => {
    const secretUrl = 'https://sync.example.com?token=SUPERSECRET';
    const queryErr = configError(() => load({ env: { WORKLOG_SYNC_URL: secretUrl } }));
    expect(queryErr.message).not.toContain('SUPERSECRET');
    expect(queryErr.message).toContain('query parameters');

    writeRc(JSON.stringify({ syncUrl: 'https://user:hiddenpw@sync.example.com' }));
    expect(configError(() => load()).message).not.toContain('hiddenpw');

    writeRc(JSON.stringify({ syncToken: 'bad secret token' }));
    expect(configError(() => load()).message).not.toContain('bad secret token');
  });

  it('parses autoSync from ~/.worklogrc and WORKLOG_AUTO_SYNC override', () => {
    writeRc(JSON.stringify({ autoSync: false }));
    expect(load().autoSync).toBe(false);
    expect(load({ env: { WORKLOG_AUTO_SYNC: '1' } }).autoSync).toBe(true);
    expect(load({ env: { WORKLOG_AUTO_SYNC: '0' } }).autoSync).toBe(false);
    expect(load({ env: { WORKLOG_AUTO_SYNC: 'false' } }).autoSync).toBe(false);
    expect(configError(() => load({ env: { WORKLOG_AUTO_SYNC: 'maybe' } })).key).toBe('autoSync');

    writeRc(JSON.stringify({ autoSync: 'yes' }));
    expect(configError(() => load()).key).toBe('autoSync');
  });

  it('merges validated updates atomically in updateRcConfig and rejects symlinks', () => {
    writeRc(JSON.stringify({ defaultProject: 'alpha', telemetryEnabled: false }));
    updateRcConfig(
      { syncUrl: 'https://sync.example.com///', syncToken: 'wl_sync_valid_token_1234' },
      { env: {}, homeDir: home, cwd: home },
    );
    expect(JSON.parse(fs.readFileSync(path.join(home, '.worklogrc'), 'utf8'))).toEqual({
      defaultProject: 'alpha',
      telemetryEnabled: false,
      syncUrl: 'https://sync.example.com',
      syncToken: 'wl_sync_valid_token_1234',
    });

    const invalidErr = configError(() =>
      updateRcConfig({ syncUrl: 'https://sync.example.com?token=LEAK' }, { env: {}, homeDir: home, cwd: home }),
    );
    expect(invalidErr.message).not.toContain('LEAK');

    const dirPath = path.join(home, 'dir-rc');
    fs.mkdirSync(dirPath);
    expect(configError(() =>
      updateRcConfig({ telemetryEnabled: true }, { env: { WORKLOG_CONFIG: dirPath }, homeDir: home, cwd: home }),
    ).message).toBe('WORKLOG_CONFIG file must be a regular file.');

    const badJsonPath = path.join(home, 'bad.json');
    fs.writeFileSync(badJsonPath, '{oops');
    expect(configError(() =>
      updateRcConfig({ telemetryEnabled: true }, { env: { WORKLOG_CONFIG: badJsonPath }, homeDir: home, cwd: home }),
    ).message).toBe('WORKLOG_CONFIG file could not be read or parsed as JSON.');

    const arrayPath = path.join(home, 'array.json');
    fs.writeFileSync(arrayPath, '[]');
    expect(configError(() =>
      updateRcConfig({ telemetryEnabled: true }, { env: { WORKLOG_CONFIG: arrayPath }, homeDir: home, cwd: home }),
    ).message).toBe('WORKLOG_CONFIG file must contain a JSON object.');

    if (process.platform !== 'win32') {
      const loosePath = path.join(home, 'loose.json');
      fs.writeFileSync(loosePath, '{}', { mode: 0o644 });
      updateRcConfig({ telemetryEnabled: true }, { env: { WORKLOG_CONFIG: loosePath }, homeDir: home, cwd: home });
      expect(fs.statSync(loosePath).mode & 0o777).toBe(0o600);
    }

    const target = path.join(home, 'real.json');
    const link = path.join(home, '.worklogrc-link');
    fs.writeFileSync(target, '{}');
    try {
      fs.symlinkSync(target, link);
      const linkErr = configError(() =>
        updateRcConfig({ telemetryEnabled: true }, { env: { WORKLOG_CONFIG: link }, homeDir: home, cwd: home }),
      );
      expect(linkErr.message).toBe('WORKLOG_CONFIG file must be a regular file.');
    } catch (error) {
      // Windows without Developer Mode may disallow creating symlinks in temp dirs.
      if (!(error instanceof Error && 'code' in error && error.code === 'EPERM')) {
        throw error;
      }
    }
  });
});
