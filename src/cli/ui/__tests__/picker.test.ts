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

  it('keeps focused row unambiguous when NO_COLOR disables ANSI styling', async () => {
    const noColorTheme = createTheme({
      stream: { isTTY: true },
      env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color', NO_COLOR: '1' },
      platform: 'darwin',
      columns: 80,
    });
    expect(noColorTheme.color).toBe(false);

    const threads = [
      makeThread('t-1', 'Active task', 'in_progress'),
      makeThread('t-2', 'Other task', 'blocked'),
    ];
    const frames: string[] = [];
    const mock = createMockStreams();
    const captureStdout = {
      write: (chunk: string) => {
        frames.push(chunk);
        return mock.stdout.write(chunk);
      },
    };

    const promise = pickThread(threads, 't-1', noColorTheme, { stdin: mock.stdin, stdout: captureStdout });
    mock.emitKey('\x1b[B'); // move focus to t-2 (while t-1 stays active)
    mock.emitKey('\r');

    const selected = await promise;
    expect(selected?.id).toBe('t-2');

    // Inspect the second rendered frame (after moving focus to t-2): exactly one row has the pointer glyph.
    const renderedFrames = frames.filter((chunk) => chunk.includes('Select active thread'));
    const secondFrame = renderedFrames[1] ?? '';
    const rowLines = secondFrame.trimEnd().split('\n').slice(1);
    expect(rowLines).toHaveLength(2);
    expect(rowLines[0]).toMatch(/^  /);
    expect(rowLines[0]).toContain('active');
    expect(rowLines[1]).toMatch(/^▸ /);
  });

  it('tracks wrapped visual rows and clips long titles so redraws never leave ghost lines', async () => {
    const narrowTheme = createTheme({
      stream: { isTTY: true },
      env: { LANG: 'en_US.UTF-8', TERM: 'xterm-256color' },
      platform: 'darwin',
      columns: 40,
    });
    const threads = [
      makeThread('t-1', 'A very long thread title that would definitely wrap on a narrow terminal window', 'in_progress'),
      makeThread('t-2', 'Second long task title for testing cursor rollback accurately', 'blocked'),
    ];
    const writes: string[] = [];
    const mock = createMockStreams();
    const captureStdout = {
      write: (chunk: string) => {
        writes.push(chunk);
        return mock.stdout.write(chunk);
      },
    };

    const promise = pickThread(threads, 't-1', narrowTheme, { stdin: mock.stdin, stdout: captureStdout });
    mock.emitKey('\x1b[B');
    mock.emitKey('q');

    await expect(promise).resolves.toBeNull();
    // On a 40-col terminal, the header wraps to 2 visual rows and each item is 1–2 rows, so cursor-up must exceed logical line count (3).
    const cursorUpMatch = writes.join('').match(/\x1b\[(\d+)A/);
    expect(cursorUpMatch).not.toBeNull();
    const movedUp = Number(cursorUpMatch?.[1] ?? 0);
    expect(movedUp).toBeGreaterThan(3);
  });
});
