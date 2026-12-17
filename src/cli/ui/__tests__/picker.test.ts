import { EventEmitter } from 'node:events';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../../storage/contracts.js';
import { pickThread, type PickerInputStream } from '../picker.js';
import { createTheme } from '../theme.js';

const makeThread = (id: string, title: string, status: Thread['status'] = 'in_progress'): Thread => ({
  id,
  projectId: 'payments-api',
  title,
  status,
  latestBranch: 'feat/test',
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T12:00:00.000Z',
});

const createMockStreams = () => {
  const emitter = new EventEmitter();
  const rawModes: boolean[] = [];
  let paused = false;
  let resumed = false;
  const writes: string[] = [];

  const stdin: PickerInputStream = {
    isTTY: true,
    isRaw: false,
    setRawMode: (mode: boolean) => {
      rawModes.push(mode);
    },
    resume: () => {
      resumed = true;
    },
    pause: () => {
      paused = true;
    },
    on: (event, listener) => {
      emitter.on(event, listener);
    },
    off: (event, listener) => {
      emitter.off(event, listener);
    },
  };

  const stdout = {
    write: (chunk: string) => {
      writes.push(chunk);
      return true;
    },
  };

  return {
    stdin,
    stdout,
    emitKey: (key: string) => emitter.emit('data', Buffer.from(key, 'utf8')),
    rawModes,
    isPaused: () => paused,
    isResumed: () => resumed,
    listenerCount: () => emitter.listenerCount('data'),
    output: () => writes.join(''),
  };
};

const styledTheme = createTheme({
  stream: { isTTY: true },
  env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color' },
  platform: 'darwin',
});

describe('pickThread', () => {
  it('navigates with arrow and vim keys and confirms selection while restoring terminal state', async () => {
    const threads = [
      makeThread('t-1', 'Stripe webhook retry', 'blocked'),
      makeThread('t-2', 'OAuth PKCE flow', 'in_progress'),
      makeThread('t-3', 'Billing ledger export', 'in_progress'),
    ];
    const mock = createMockStreams();

    const promise = pickThread(threads, 't-1', styledTheme, { stdin: mock.stdin, stdout: mock.stdout });
    mock.emitKey('\x1b[B'); // down -> t-2
    mock.emitKey('j');      // down -> t-3
    mock.emitKey('\x1b[A'); // up -> t-2
    mock.emitKey('\r');     // enter

    const selected = await promise;
    expect(selected?.id).toBe('t-2');
    expect(mock.isResumed()).toBe(true);
    expect(mock.isPaused()).toBe(true);
    expect(mock.rawModes).toEqual([true, false]);
    expect(mock.listenerCount()).toBe(0);
    expect(mock.output()).toContain('\x1b[?25l');
    expect(mock.output()).toContain('\x1b[?25h');
    expect(stripVTControlCharacters(mock.output())).toContain('Stripe webhook retry');
  });

  it.each(['\x1b', 'q', '\x03'])('cancels cleanly on %j and restores cursor and raw mode', async (key) => {
    const threads = [makeThread('t-1', 'Alpha'), makeThread('t-2', 'Beta')];
    const mock = createMockStreams();

    const promise = pickThread(threads, 't-1', styledTheme, { stdin: mock.stdin, stdout: mock.stdout });
    mock.emitKey(key);

    await expect(promise).resolves.toBeNull();
    expect(mock.rawModes).toEqual([true, false]);
    expect(mock.isPaused()).toBe(true);
    expect(mock.listenerCount()).toBe(0);
    expect(mock.output().endsWith('\x1b[?25h')).toBe(true);
  });

  it('cleans up on SIGINT without leaking process listeners', async () => {
    const threads = [makeThread('t-1', 'Alpha')];
    const mock = createMockStreams();
    const beforeSigint = process.listenerCount('SIGINT');

    const promise = pickThread(threads, 't-1', styledTheme, { stdin: mock.stdin, stdout: mock.stdout });
    expect(process.listenerCount('SIGINT')).toBe(beforeSigint + 1);
    const sigintListeners = process.listeners('SIGINT');
    const latest = sigintListeners[sigintListeners.length - 1] as (() => void) | undefined;
    const spy = vi.fn(() => latest?.());
    spy();

    await expect(promise).resolves.toBeNull();
    expect(process.listenerCount('SIGINT')).toBe(beforeSigint);
    expect(mock.rawModes).toEqual([true, false]);
  });
});
