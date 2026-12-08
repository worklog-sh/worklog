import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BIN = path.join(REPO_ROOT, 'dist', 'bin.js');
const MAX_RUN_MS = 1000;

let home: string;

const cli = (...args: string[]) => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    WORKLOG_DB_PATH: path.join(home, 'log.db'),
  };
  delete env.WORKLOG_CONFIG;
  const started = performance.now();
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd: home, env, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim(), ms: performance.now() - started };
};

beforeAll(() => {
  execFileSync(process.execPath, [path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-e2e-'));
}, 120_000);

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('dist/bin.js', () => {
  it('starts with a node shebang', () => {
    expect(fs.readFileSync(BIN, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
  });

  it('prints version and help', () => {
    const version = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;
    expect(cli('--version')).toMatchObject({ code: 0, stdout: version });
    expect(cli('--help')).toMatchObject({ code: 0 });
    expect(cli('add', '--help').stdout).toContain('Usage: worklog add');
  });

  it('logs via wl shorthand and add within the time budget', () => {
    cli('warm up', '-p', 'e2e');
    const timings = [cli('First note', '-p', 'e2e'), cli('add', 'Second note', '-p', 'e2e'), cli('Third', '-p', 'e2e')];
    for (const run of timings) {
      expect(run).toMatchObject({ code: 0, stderr: '' });
      expect(run.stdout).toMatch(/^\[e2e\] \(in_progress\) Logged checkpoint: /);
    }
    const median = timings.map((run) => run.ms).sort((a, b) => a - b)[1] ?? Infinity;
    expect(median).toBeLessThan(MAX_RUN_MS);

    expect(cli('read', '--active', '--jsonl').stdout.split('\n')).toHaveLength(1);
    expect(cli('daily', '-p', 'e2e').stdout).toContain('## e2e');
    expect(cli('handoff', '-p', 'e2e').stdout).toContain('## WorkLog handoff:');
  });

  it('exits 2 on invalid usage and 1 on a malformed config file', () => {
    expect(cli('add', '--bogus').code).toBe(2);
    fs.writeFileSync(path.join(home, '.worklogrc'), '{ nope');
    const result = cli('note');
    fs.rmSync(path.join(home, '.worklogrc'));
    expect(result).toMatchObject({ code: 1 });
    expect(result.stderr).toMatch(/^worklog: ~\/\.worklogrc is not valid JSON/);
  });
});
