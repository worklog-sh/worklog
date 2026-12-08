import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StorageError } from '../errors.js';
import { InMemoryStorageAdapter } from '../memory-adapter.js';
import { openStorage, spoolForConfig } from '../open.js';
import { createCheckpointSpool, MAX_SPOOL_FILES, parseSpoolRecord, spoolDirectoryFor, type SpoolRecord } from '../spool.js';
import { checkpoint, makeTempDir, removeDir, thread } from './sqlite-helpers.js';

const record = (id: string, createdAt: string): SpoolRecord => ({
  version: 1,
  thread: thread('hook-thread'),
  checkpoint: checkpoint(id, 'hook-thread', { createdAt }),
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

  it('replays records oldest first, creating missing threads without overwriting existing ones', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('late', '2025-01-03T00:00:00.000Z'));
    await spool.enqueue(record('early', '2025-01-02T00:00:00.000Z'));
    const storage = new InMemoryStorageAdapter();
    await storage.init();

    expect(await spool.replay(storage)).toEqual({ applied: 2, duplicates: 0, quarantined: 0, remaining: 0 });
    expect((await storage.listCheckpoints()).map(({ id }) => id)).toEqual(['late', 'early']);
    expect(await storage.getThreadById('hook-thread')).toMatchObject({
      updatedAt: '2025-01-03T00:00:00.000Z',
    });

    await spool.enqueue(record('again', '2025-01-04T00:00:00.000Z'));
    await storage.upsertThread(thread('hook-thread', { title: 'Renamed' }));
    await spool.replay(storage);
    expect(await storage.getThreadById('hook-thread')).toMatchObject({ title: 'Renamed' });
  });

  it('drops duplicates, quarantines invalid records, and honours maxRecords', async () => {
    const spool = createCheckpointSpool(spoolDir);
    await spool.enqueue(record('dup', '2025-01-02T00:00:00.000Z'));
    await spool.enqueue({
      version: 1,
      checkpoint: checkpoint('orphan', 'missing-thread', { createdAt: '2025-01-03T00:00:00.000Z' }),
    });
    await spool.enqueue(record('later', '2025-01-04T00:00:00.000Z'));
    fs.writeFileSync(path.join(spoolDir, 'broken.json'), '{not json');
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    await storage.upsertThread(thread('other'));
    await storage.upsertThread(thread('hook-thread'));
    await storage.appendCheckpoint(checkpoint('dup', 'hook-thread'));

    const result = await spool.replay(storage, { maxRecords: 2 });

    expect(result).toEqual({ applied: 0, duplicates: 1, quarantined: 2, remaining: 1 });
    expect(fs.readdirSync(path.join(spoolDir, 'failed'))).toHaveLength(2);
    expect(fs.readdirSync(path.join(spoolDir, 'failed'))).toContain('broken.json');
    expect(await spool.replay(storage)).toEqual({ applied: 1, duplicates: 0, quarantined: 0, remaining: 0 });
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
    fs.writeFileSync(path.join(spoolDir, 'interrupted.json.tmp-1-abcd'), '{"version":1,"chec');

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
    expect(parseSpoolRecord(record('ok', '2025-01-02T00:00:00.000Z'))).not.toBeNull();
    expect(parseSpoolRecord({ version: 2, checkpoint: checkpoint('x', 'y') })).toBeNull();
    expect(parseSpoolRecord({ version: 1, checkpoint: { ...checkpoint('x', 'y'), type: 'bogus' } })).toBeNull();
    expect(parseSpoolRecord({ version: 1, thread: { id: 'only' }, checkpoint: checkpoint('x', 'y') })).toBeNull();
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
});
