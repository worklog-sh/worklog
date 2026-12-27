import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageError } from '../errors.js';
import { InMemoryStorageAdapter } from '../memory-adapter.js';
import { openStorage, spoolForConfig } from '../open.js';
import { createCheckpointSpool, MAX_SPOOL_FILES, parseSpoolRecord, spoolDirectoryFor, type SpoolRecord } from '../spool.js';
import { checkpointCommand, makeTempDir, removeDir, seedThread } from './sqlite-helpers.js';

const spoolFileName = (checkpointId: string): string =>
  `${createHash('sha256').update(checkpointId).digest('hex')}.json`;

/** A Git hook record that resolves the active thread for worklog. */
const record = (id: string, createdAt: string): SpoolRecord => ({
  version: 2,
  command: {
    checkpoint: { id, source: 'git', type: 'progress', summary: `Commit ${id}`, branch: 'main', createdAt },
    target: {
      kind: 'resolve',
      project: { key: 'worklog', displayName: 'WorkLog' },
      newThread: { id: 'hook-thread', title: 'Hook thread' },
    },
  },
});

describe('checkpoint spool', () => {
  let directory: string;
  let spoolDir: string;

  beforeEach(() => {
    directory = makeTempDir();
    spoolDir = path.join(directory, 'spool');
  });

  afterEach(() => {
    removeDir(directory);
  });

  it('places the spool next to file databases and disables it for :memory:', () => {
    expect(spoolDirectoryFor(path.join(directory, 'log.db'))).toBe(spoolDir);
    expect(spoolDirectoryFor(':memory:')).toBeNull();
    expect(spoolForConfig({ type: 'memory' })).toBeNull();
    expect(spoolForConfig({ type: 'sqlite', dbPath: ':memory:' })).toBeNull();
  });

  it('replays records oldest first into one resolved thread', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('late', '2025-01-03T00:00:00.000Z'));
    await spool.enqueue(record('early', '2025-01-02T00:00:00.000Z'));
    const storage = new InMemoryStorageAdapter();
    await storage.init();

    expect(await spool.replay(storage)).toEqual({ applied: 2, duplicates: 0, quarantined: 0, remaining: 0 });
    expect((await storage.listCheckpoints()).map(({ id }) => id)).toEqual(['late', 'early']);
    expect(await storage.listThreads()).toEqual([
      expect.objectContaining({
        id: 'hook-thread',
        createdAt: '2025-01-02T00:00:00.000Z',
        updatedAt: '2025-01-03T00:00:00.000Z',
        latestCheckpointId: 'late',
      }),
    ]);
  });

  it('replays WL-05 (version 1) records, mapping legacy fields', async () => {
    fs.mkdirSync(spoolDir, { recursive: true });
    fs.writeFileSync(
      path.join(spoolDir, 'legacy.json'),
      JSON.stringify({
        version: 1,
        thread: {
          id: 'legacy-thread',
          project: 'WorkLog CLI',
          title: 'Legacy',
          status: 'active',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
        checkpoint: {
          id: 'legacy-cp',
          threadId: 'legacy-thread',
          source: 'git',
          type: 'finished',
          summary: 'Merged',
          createdAt: '2025-01-02T00:00:00.000Z',
        },
      }),
    );
    const storage = new InMemoryStorageAdapter();
    await storage.init();

    expect(await createCheckpointSpool(spoolDir).replay(storage))
      .toEqual({ applied: 1, duplicates: 0, quarantined: 0, remaining: 0 });
    await expect(storage.getThreadById('legacy-thread')).resolves.toMatchObject({
      projectId: 'worklog-cli',
      status: 'completed',
    });
    await expect(storage.getCheckpointById('legacy-cp')).resolves.toMatchObject({ type: 'completed' });
  });

  it('drops duplicates, quarantines invalid records, and honours maxRecords', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('dup', '2025-01-02T00:00:00.000Z'));
    await spool.enqueue({
      version: 2,
      command: checkpointCommand('orphan', 'missing-thread', { createdAt: '2025-01-03T00:00:00.000Z' }),
    });
    await spool.enqueue(record('later', '2025-01-04T00:00:00.000Z'));
    fs.writeFileSync(path.join(spoolDir, 'broken.json'), '{not json');
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    await seedThread(storage, 'other');
    await storage.recordCheckpoint(checkpointCommand('dup', 'other'));

    const result = await spool.replay(storage, { maxRecords: 2 });

    expect(result).toEqual({ applied: 0, duplicates: 1, quarantined: 2, remaining: 1 });
    expect(fs.readdirSync(path.join(spoolDir, 'failed'))).toHaveLength(2);
    expect(fs.readdirSync(path.join(spoolDir, 'failed'))).toContain('broken.json');
    expect(await spool.replay(storage)).toEqual({ applied: 1, duplicates: 0, quarantined: 0, remaining: 0 });
  });

  it('skips files another process holds locked and retries cleanup without quarantining applied records', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('first', '2025-01-02T00:00:00.000Z'));
    await spool.enqueue(record('second', '2025-01-03T00:00:00.000Z'));
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    const lockError = (): Error => Object.assign(new Error('resource busy'), { code: 'EBUSY' });
    const realReadFile = fsPromises.readFile;
    const readFile = vi.spyOn(fsPromises, 'readFile').mockImplementation(async (file, options) => {
      if (String(file).endsWith(spoolFileName('second'))) {
        throw lockError();
      }
      return realReadFile(file, options);
    });
    const unlink = vi.spyOn(fsPromises, 'unlink').mockRejectedValue(lockError());
    try {
      expect(await spool.replay(storage)).toEqual({ applied: 1, duplicates: 0, quarantined: 0, remaining: 2 });
      expect(unlink).toHaveBeenCalledTimes(5);
    } finally {
      readFile.mockRestore();
      unlink.mockRestore();
    }

    expect(fs.existsSync(path.join(spoolDir, 'failed'))).toBe(false);
    expect(await spool.replay(storage)).toEqual({ applied: 1, duplicates: 1, quarantined: 0, remaining: 0 });
  });

  it('surfaces a cleanup permission error without quarantining the applied record', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('applied', '2025-01-02T00:00:00.000Z'));
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    const unlink = vi.spyOn(fsPromises, 'unlink')
      .mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    try {
      await expect(spool.replay(storage)).rejects.toBeInstanceOf(StorageError);
    } finally {
      unlink.mockRestore();
    }

    expect(fs.existsSync(path.join(spoolDir, 'failed'))).toBe(false);
    await expect(storage.getCheckpointById('applied')).resolves.toMatchObject({ id: 'applied' });
  });

  it('treats EPERM as a transient lock on Windows and a fatal error elsewhere', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('eperm-rec', '2025-01-02T00:00:00.000Z'));
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    const unlink = vi.spyOn(fsPromises, 'unlink')
      .mockRejectedValue(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }));
    try {
      if (process.platform === 'win32') {
        expect(await spool.replay(storage)).toEqual({ applied: 1, duplicates: 0, quarantined: 0, remaining: 1 });
        expect(unlink).toHaveBeenCalledTimes(5);
      } else {
        await expect(spool.replay(storage)).rejects.toBeInstanceOf(StorageError);
        expect(unlink).toHaveBeenCalledTimes(1);
      }
    } finally {
      unlink.mockRestore();
    }

    expect(fs.existsSync(path.join(spoolDir, 'failed'))).toBe(false);
    await expect(storage.getCheckpointById('eperm-rec')).resolves.toMatchObject({ id: 'eperm-rec' });
  });

  it('does not count quarantined or duplicate records when cleanup stays locked', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('dup-locked', '2025-01-02T00:00:00.000Z'));
    fs.writeFileSync(path.join(spoolDir, 'broken-locked.json'), '{not json');
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    await seedThread(storage, 'other');
    await storage.recordCheckpoint(checkpointCommand('dup-locked', 'other'));
    const busyError = (): Error => Object.assign(new Error('resource busy'), { code: 'EBUSY' });
    const unlink = vi.spyOn(fsPromises, 'unlink').mockRejectedValue(busyError());
    const rename = vi.spyOn(fsPromises, 'rename').mockRejectedValue(busyError());
    try {
      expect(await spool.replay(storage)).toEqual({ applied: 0, duplicates: 0, quarantined: 0, remaining: 2 });
      expect(unlink).toHaveBeenCalledTimes(5);
      expect(rename).toHaveBeenCalledTimes(5);
    } finally {
      unlink.mockRestore();
      rename.mockRestore();
    }

    expect(await spool.replay(storage)).toEqual({ applied: 0, duplicates: 1, quarantined: 1, remaining: 0 });
  });

  it('keeps records when storage is unavailable', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('waiting', '2025-01-02T00:00:00.000Z'));

    const result = await spool.replay(new InMemoryStorageAdapter());

    expect(result).toEqual({ applied: 0, duplicates: 0, quarantined: 0, remaining: 1 });
  });

  it('writes atomically: one file per checkpoint ID, no leftover temp files, partial writes ignored', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('same', '2025-01-02T00:00:00.000Z'));
    await spool.enqueue(record('same', '2025-01-02T00:00:00.000Z'));
    fs.writeFileSync(path.join(spoolDir, 'interrupted.json.tmp-1-abcd'), '{"version":2,"comm');

    const names = fs.readdirSync(spoolDir);
    expect(names.filter((name) => name.endsWith('.json'))).toHaveLength(1);
    expect(names.filter((name) => name.includes('.tmp-') && name !== 'interrupted.json.tmp-1-abcd')).toEqual([]);

    const storage = new InMemoryStorageAdapter();
    await storage.init();
    expect(await spool.replay(storage)).toEqual({ applied: 1, duplicates: 0, quarantined: 0, remaining: 0 });
  });

  it.skipIf(process.platform === 'win32')('restricts spool and database file permissions', async () => {
    const dbPath = path.join(directory, 'log.db');
    const opened = await openStorage({ type: 'sqlite', dbPath });
    await opened.storage.close();
    await createCheckpointSpool(spoolDir).enqueue(record('private', '2025-01-02T00:00:00.000Z'));

    const mode = (target: string): number => fs.statSync(target).mode & 0o777;
    expect(mode(dbPath)).toBe(0o600);
    expect(mode(spoolDir)).toBe(0o700);
    for (const name of fs.readdirSync(spoolDir)) {
      expect(mode(path.join(spoolDir, name))).toBe(0o600);
    }
  });

  it('rejects writes once the spool is full', async () => {
    fs.mkdirSync(spoolDir, { recursive: true });
    for (let index = 0; index < MAX_SPOOL_FILES; index += 1) {
      fs.writeFileSync(path.join(spoolDir, `${index}.json`), '{}');
    }

    await expect(createCheckpointSpool(spoolDir).enqueue(record('overflow', '2025-01-02T00:00:00.000Z'))).rejects.toBeInstanceOf(
      StorageError,
    );
  });

  it('validates record shape without trusting JSON input', () => {
    const valid = record('ok', '2025-01-02T00:00:00.000Z');
    expect(parseSpoolRecord(valid)).toEqual(valid);
    expect(parseSpoolRecord({ version: 3, command: valid.command })).toBeNull();
    expect(parseSpoolRecord({ version: 2, checkpoint: valid.command.checkpoint })).toBeNull();
    expect(parseSpoolRecord({
      version: 2,
      command: { ...valid.command, checkpoint: { ...valid.command.checkpoint, type: 'bogus' } },
    })).toBeNull();
    expect(parseSpoolRecord({ version: 2, command: { ...valid.command, status: 'active' } })).toBeNull();
    expect(parseSpoolRecord({ version: 2, command: { ...valid.command, target: { kind: 'resolve' } } })).toBeNull();
    expect(parseSpoolRecord({
      version: 1,
      thread: { id: 'only' },
      checkpoint: { ...valid.command.checkpoint, threadId: 'y' },
    })).toBeNull();
  });

  it('replays automatically from openStorage unless disabled', async () => {
    const dbPath = path.join(directory, 'log.db');
    await createCheckpointSpool(spoolDir).enqueue(record('queued', '2025-01-02T00:00:00.000Z'));

    const skipped = await openStorage({ type: 'sqlite', dbPath }, { replaySpool: false });
    expect(skipped.replay).toBeNull();
    await skipped.storage.close();

    const opened = await openStorage({ type: 'sqlite', dbPath });
    try {
      expect(opened.replay?.applied).toBe(1);
      expect(await opened.storage.getCheckpointById('queued')).not.toBeNull();
    } finally {
      await opened.storage.close();
    }
  });

  it('quarantines oversized or symlink spool files and applies sanitizeText on replay', async () => {
    const spool = createCheckpointSpool(spoolDir);
    const base = record('raw-secret', '2025-01-02T00:00:00.000Z');
    await spool.enqueue({
      version: 2,
      command: {
        ...base.command,
        checkpoint: {
          ...base.command.checkpoint,
          summary: 'SECRET_TOKEN',
        },
        target: base.command.target.kind === 'resolve'
          ? {
              ...base.command.target,
              project: {
                ...base.command.target.project,
                remoteUrl: 'https://user:pass@SECRET_HOST/org/repo.git?token=raw',
              },
            }
          : base.command.target,
      },
    });
    fs.writeFileSync(path.join(spoolDir, 'oversized.json'), 'x'.repeat(70_000));
    const outside = path.join(directory, 'outside.json');
    fs.writeFileSync(outside, JSON.stringify(record('sym', '2025-01-03T00:00:00.000Z')));
    if (process.platform !== 'win32') {
      fs.symlinkSync(outside, path.join(spoolDir, 'symlink.json'));
    }

    const storage = new InMemoryStorageAdapter();
    await storage.init();
    const res = await spool.replay(storage, {
      sanitizeText: (text) => text.replace(/SECRET_TOKEN|SECRET_HOST/g, '[REDACTED]'),
    });

    expect(res.applied).toBe(1);
    expect(res.quarantined).toBe(process.platform === 'win32' ? 1 : 2);
    expect((await storage.getCheckpointById('raw-secret'))?.summary).toBe('[REDACTED]');
    expect((await storage.findProject('worklog'))?.remoteUrl).toBe('https://[REDACTED]/org/repo.git');
    expect(await storage.getCheckpointById('sym')).toBeNull();
  });
});
