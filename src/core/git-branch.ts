import fs from 'node:fs';
import path from 'node:path';
import type { ReadTextFile } from './views/infer-project.js';

const defaultReadTextFile: ReadTextFile = (filePath) => {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
};

const parseHeadBranch = (head: string): string | null => {
  const firstLine = head.split(/\r?\n/, 1)[0]?.trim() ?? '';
  const prefix = 'ref: refs/heads/';
  if (!firstLine.startsWith(prefix)) {
    return null;
  }
  const branch = firstLine.slice(prefix.length).trim();
  return branch === '' ? null : branch;
};

const linkedHeadPath = (dir: string, dotGitFile: string): string | null => {
  const match = /^gitdir:\s*(.+)$/m.exec(dotGitFile);
  if (match?.[1] === undefined) {
    return null;
  }
  return path.join(path.resolve(dir, match[1].trim()), 'HEAD');
};

/** Reads the current Git branch directly from `.git/HEAD` without spawning git; returns null if detached or not a repo. */
export const readGitBranch = (cwd: string, readFile: ReadTextFile = defaultReadTextFile): string | null => {
  try {
    const start = path.resolve(cwd);
    for (let dir = start; ; dir = path.dirname(dir)) {
      const head = readFile(path.join(dir, '.git', 'HEAD'));
      if (head !== null) {
        return parseHeadBranch(head);
      }
      const dotGitFile = readFile(path.join(dir, '.git'));
      if (dotGitFile !== null) {
        const headPath = linkedHeadPath(dir, dotGitFile);
        const linkedHead = headPath === null ? null : readFile(headPath);
        return linkedHead === null ? null : parseHeadBranch(linkedHead);
      }
      if (path.dirname(dir) === dir) {
        return null;
      }
    }
  } catch {
    return null;
  }
};
