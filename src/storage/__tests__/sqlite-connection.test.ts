import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionError, ValidationError } from '../errors.js';
import { inspectPragma, openDatabase } from '../sqlite/connection.js';
import { isSupportedNodeVersion, loadDriver } from '../sqlite/driver.js';
import { defaultDatabasePath, resolveDatabasePath } from '../sqlite/paths.js';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import { makeTempDir, openRaw, removeDir, seedThread } from './sqlite-helpers.js';

describe('SQLite connection', () => {
  let directory: string;

  beforeEach(() => {
    directory = makeTempDir();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    removeDir(directory);
  });

  it('configures WAL and the required pragmas on file databases', async () => {
    const Driver = await loadDriver();
    const db = openDatabase(Driver, { type: 'sqlite', dbPath: path.join(directory, 'log.db'), busyTimeoutMs: 1234 });
    try {
      expect(inspectPragma(db, 'journal_mode')).toBe('wal');
      expect(inspectPragma(db, 'synchronous')).toBe(1);
      expect(inspectPragma(db, 'foreign_keys')).toBe(1);
      expect(inspectPragma(db, 'trusted_schema')).toBe(0);
      expect(inspectPragma(db, 'temp_store')).toBe(2);
      expect(inspectPragma(db, 'journal_size_limit')).toBe(67108864);
      expect(inspectPragma(db, 'busy_timeout')).toBe(1234);
    } finally {
      db.close();
    }
  });

  it('creates missing parent directories', async () => {
    const dbPath = path.join(directory, 'nested', 'deeper', 'log.db');
    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });

    await adapter.init();
    await adapter.close();

    expect(fs.existsSync(dbPath)).toBe(true);
  });

  it('defaults to ~/.worklog/log.db and expands ~ paths', () => {
    expect(defaultDatabasePath()).toBe(path.join(os.homedir(), '.worklog', 'log.db'));
    expect(resolveDatabasePath(undefined)).toBe(defaultDatabasePath());
    expect(resolveDatabasePath('~/custom/log.db')).toBe(path.join(os.homedir(), 'custom', 'log.db'));
  });

  it('creates the default database under the home directory', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(directory);
    const adapter = new SqliteStorageAdapter();

    await adapter.init();
    await seedThread(adapter, 'home-thread');
    await adapter.close();

    expect(fs.existsSync(path.join(directory, '.worklog', 'log.db'))).toBe(true);
  });

  it('shares one open for concurrent init calls and tolerates repeated close calls', async () => {
    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath: path.join(directory, 'log.db') });

    await Promise.all([adapter.init(), adapter.init(), adapter.init()]);
    await seedThread(adapter, 'shared');
    await adapter.init();
    await adapter.close();
    await adapter.close();

    await expect(adapter.getThreadById('shared')).rejects.toBeInstanceOf(ConnectionError);
    await adapter.init();
    expect(await adapter.getThreadById('shared')).toMatchObject({ id: 'shared' });
    await adapter.close();
  });

  it('rejects invalid configuration with ValidationError', async () => {
    await expect(new SqliteStorageAdapter({ type: 'sqlite', dbPath: '' }).init()).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      new SqliteStorageAdapter({ type: 'sqlite', dbPath: ':memory:', busyTimeoutMs: -1 }).init(),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('fails with ConnectionError when the data directory cannot be created', async () => {
    const blocker = path.join(directory, 'file');
    fs.writeFileSync(blocker, 'not a directory');
    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath: path.join(blocker, 'log.db') });

    await expect(adapter.init()).rejects.toBeInstanceOf(ConnectionError);
  });

  it('refuses to adopt a non-WorkLog SQLite database without modifying it', async () => {
    const dbPath = path.join(directory, 'foreign.db');
    const foreign = openRaw(dbPath);
    foreign.exec('CREATE TABLE notes (body TEXT)');
    foreign.close();

    await expect(new SqliteStorageAdapter({ type: 'sqlite', dbPath }).init()).rejects.toBeInstanceOf(
      ConnectionError,
    );

    const reopened = openRaw(dbPath);
    expect(reopened.pragma('journal_mode', { simple: true })).toBe('delete');
    reopened.close();
  });

  it('guards the driver against unsupported Node.js versions', () => {
    expect(isSupportedNodeVersion('v22.14.0')).toBe(true);
    expect(isSupportedNodeVersion('22.23.5')).toBe(true);
    expect(isSupportedNodeVersion('24.0.0')).toBe(true);
    expect(isSupportedNodeVersion('v22.13.1')).toBe(false);
    expect(isSupportedNodeVersion('20.19.0')).toBe(false);
  });

  it('opens a fresh database simultaneously across barrier-synchronized worker threads', async () => {
    const { Worker } = await import('node:worker_threads');
    const connectionModuleUrl = new URL('../sqlite/connection.ts', import.meta.url).href;
    const workerCode = `
      import { parentPort, workerData } from 'node:worker_threads';
      import Database from 'better-sqlite3';
      import { inspectPragma, openDatabase } from ${JSON.stringify(connectionModuleUrl)};

      const barrier = new Int32Array(workerData.barrier);
      Atomics.add(barrier, 0, 1);
      while (Atomics.load(barrier, 0) < workerData.count) {}

      const db = openDatabase(Database, { type: 'sqlite', dbPath: workerData.dbPath, busyTimeoutMs: 5000 });
      const busyTimeout = inspectPragma(db, 'busy_timeout');
      db.close();
      parentPort.postMessage({ busyTimeout });
    `;
    const count = 6;
    const dbPath = path.join(directory, 'barrier.db');
    const barrier = new SharedArrayBuffer(4);
    const results = await Promise.all(
      Array.from({ length: count }, () =>
        new Promise<{ busyTimeout: unknown }>((resolve, reject) => {
          const worker = new Worker(workerCode, {
            eval: true,
            execArgv: ['--import', 'tsx'],
            workerData: { barrier, count, dbPath },
          });
          worker.once('message', (msg: { busyTimeout: unknown }) => resolve(msg));
          worker.once('error', reject);
        }),
      ),
    );
    expect(results).toEqual(Array.from({ length: count }, () => ({ busyTimeout: 5000 })));
  });

  it.skipIf(process.platform === 'win32')('tightens ~/.worklog dir to 0o700 and restricts db, wal, and shm files to 0o600', async () => {
    const worklogDir = path.join(directory, '.worklog');
    fs.mkdirSync(worklogDir, { mode: 0o755 });
    fs.chmodSync(worklogDir, 0o755);

    const dbPath = path.join(worklogDir, 'log.db');
    const adapter = new SqliteStorageAdapter({ type: 'sqlite', dbPath });
    await adapter.init();
    await seedThread(adapter, 'perm-check');

    const modeOf = (target: string): number => fs.lstatSync(target).mode & 0o777;
    expect(modeOf(worklogDir)).toBe(0o700);
    expect(modeOf(dbPath)).toBe(0o600);
    if (fs.existsSync(`${dbPath}-wal`)) {
      expect(modeOf(`${dbPath}-wal`)).toBe(0o600);
    }
    if (fs.existsSync(`${dbPath}-shm`)) {
      expect(modeOf(`${dbPath}-shm`)).toBe(0o600);
    }
    await adapter.close();
  });

  it.skipIf(process.platform === 'win32')('refuses to open a symlinked database file or sidecar', async () => {
    const target = path.join(directory, 'real-target.db');
    const linkPath = path.join(directory, 'symlink.db');
    fs.symlinkSync(target, linkPath);

    await expect(new SqliteStorageAdapter({ type: 'sqlite', dbPath: linkPath }).init())
      .rejects.toBeInstanceOf(ConnectionError);
    expect(fs.existsSync(target)).toBe(false);
  });
});
