import { clip, displayTitle, shortId, singleLine } from '../../core/index.js';
import type { Thread } from '../../storage/contracts.js';
import { padEndVisible, visibleLength, type Theme } from './theme.js';

export type PickerInputStream = {
  readonly isTTY?: boolean;
  readonly isRaw?: boolean;
  setRawMode?(mode: boolean): void;
  resume(): void;
  pause(): void;
  on(event: 'data', listener: (chunk: Buffer | string) => void): void;
  off(event: 'data', listener: (chunk: Buffer | string) => void): void;
};

export type PickerOutputStream = {
  write(chunk: string): unknown;
};

export type ThreadPickerIO = {
  readonly stdin?: PickerInputStream;
  readonly stdout?: PickerOutputStream;
};

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const CLEAR_BELOW = '\x1b[J';
const STATUS_COL_WIDTH = 13;
const MIN_TITLE_BUDGET = 16;
const MAX_BRANCH_CHARS = 28;

const formatStatusCell = (thread: Thread, theme: Theme): string => {
  const dot = theme.glyphs.dot;
  const label = thread.status === 'blocked'
    ? theme.blocked(`${dot} BLOCKED`)
    : thread.status === 'completed'
      ? theme.completed(`${dot} COMPLETED`)
      : theme.inProgress(`${dot} IN PROGRESS`);
  return padEndVisible(label, STATUS_COL_WIDTH);
};

const visualRowCount = (lines: readonly string[], columns: number): number => {
  const width = Math.max(1, columns);
  return lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(visibleLength(line) / width)), 0);
};

const renderPickerLines = (
  threads: readonly Thread[],
  selectedIndex: number,
  activeThreadId: string | null,
  theme: Theme,
): readonly string[] => {
  const g = theme.glyphs;
  const arrows = theme.unicode ? '↑/↓' : 'up/down';
  const sep = theme.unicode ? ' · ' : ' | ';
  const header = `${theme.bold('Select active thread')} ${theme.dim(`(${arrows} or j/k, Enter to switch, Esc/q to cancel)`)}`;
  const rows = threads.map((thread, index) => {
    const isFocused = index === selectedIndex;
    const isActive = thread.id === activeThreadId;
    const pointer = isFocused ? theme.accentBold(g.pointer) : ' ';
    const status = formatStatusCell(thread, theme);
    const metaParts = [
      shortId(thread.id),
      ...(thread.latestBranch ? [clip(singleLine(thread.latestBranch), MAX_BRANCH_CHARS)] : []),
      ...(isActive ? ['active'] : []),
    ];
    const metaPlain = metaParts.join(sep);
    // Reserve space for pointer, status column, separators, and metadata so rows fit on one line.
    const fixedWidth = 2 + STATUS_COL_WIDTH + 1 + 2 + visibleLength(metaPlain);
    const titleBudget = Math.max(MIN_TITLE_BUDGET, theme.columns - fixedWidth);
    const title = theme.highlightRedacted(clip(displayTitle(thread), titleBudget));
    const styledTitle = isFocused ? theme.accentBold(title) : title;
    const meta = theme.dim(metaPlain);
    return `${pointer} ${status} ${styledTitle}  ${meta}`;
  });
  return [header, ...rows];
};

const parseKeyAction = (raw: string): 'up' | 'down' | 'confirm' | 'cancel' | 'noop' => {
  if (raw === '\x03' || raw === '\x1b' || raw === 'q' || raw === 'Q') {
    return 'cancel';
  }
  if (raw === '\r' || raw === '\n') {
    return 'confirm';
  }
  if (raw === '\x1b[A' || raw === 'k' || raw === 'K') {
    return 'up';
  }
  if (raw === '\x1b[B' || raw === 'j' || raw === 'J') {
    return 'down';
  }
  return 'noop';
};

/** Zero-dependency interactive arrow-key thread selector; always restores terminal state. */
export const pickThread = async (
  threads: readonly Thread[],
  activeThreadId: string | null,
  theme: Theme,
  io: ThreadPickerIO = {},
): Promise<Thread | null> => {
  if (threads.length === 0) {
    return null;
  }

  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const initialIndex = Math.max(0, threads.findIndex((thread) => thread.id === activeThreadId));
  let selectedIndex = initialIndex;
  let renderedLineCount = 0;

  const draw = (): void => {
    if (renderedLineCount > 0) {
      stdout.write(`\x1b[${renderedLineCount}A\r${CLEAR_BELOW}`);
    }
    const lines = renderPickerLines(threads, selectedIndex, activeThreadId, theme);
    renderedLineCount = visualRowCount(lines, theme.columns);
    stdout.write(`${lines.join('\n')}\n`);
  };

  const clearRendered = (): void => {
    if (renderedLineCount > 0) {
      stdout.write(`\x1b[${renderedLineCount}A\r${CLEAR_BELOW}`);
      renderedLineCount = 0;
    }
  };

  const wasRaw = stdin.isRaw === true;
  let onData: ((chunk: Buffer | string) => void) | undefined;
  let onSigint: (() => void) | undefined;

  try {
    stdout.write(HIDE_CURSOR);
    stdin.setRawMode?.(true);
    stdin.resume();
    draw();

    return await new Promise<Thread | null>((resolve) => {
      let settled = false;
      const finish = (choice: Thread | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(choice);
      };

      onSigint = () => finish(null);
      onData = (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const action = parseKeyAction(text);
        if (action === 'up') {
          selectedIndex = (selectedIndex - 1 + threads.length) % threads.length;
          draw();
        } else if (action === 'down') {
          selectedIndex = (selectedIndex + 1) % threads.length;
          draw();
        } else if (action === 'confirm') {
          finish(threads[selectedIndex] ?? null);
        } else if (action === 'cancel') {
          finish(null);
        }
      };

      process.on('SIGINT', onSigint);
      stdin.on('data', onData);
    });
  } finally {
    if (onData !== undefined) {
      stdin.off('data', onData);
    }
    if (onSigint !== undefined) {
      process.off('SIGINT', onSigint);
    }
    stdin.setRawMode?.(wasRaw);
    stdin.pause();
    clearRendered();
    stdout.write(SHOW_CURSOR);
  }
};
