import fs from 'node:fs';
import path from 'node:path';
import { normalizeProjectKey } from '../../storage/project-key.js';

export type ReadTextFile = (filePath: string) => string | null;

const readTextFile: ReadTextFile = (filePath) => {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
};

const toKey = (raw: string): string | null => {
  try {
    return normalizeProjectKey(raw);
  } catch {
    return null;
  }
};

/** The `url` of `[remote "origin"]` in a Git config file. */
export const originUrl = (config: string): string | null => {
  let inOrigin = false;
  for (const rawLine of config.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('[')) {
      inOrigin = /^\[remote\s+"origin"\]$/.test(line);
    } else if (inOrigin) {
      const match = /^url\s*=\s*(.+)$/.exec(line);
      if (match?.[1] !== undefined) {
        return match[1].trim();
      }
    }
  }
  return null;
};

/** Config path for a `.git` file (worktrees and submodules point to their real Git directory). */
const linkedConfigPath = (dir: string, dotGitFile: string, readFile: ReadTextFile): string | null => {
  const match = /^gitdir:\s*(.+)$/m.exec(dotGitFile);
  if (match?.[1] === undefined) {
    return null;
  }
  const gitDir = path.resolve(dir, match[1].trim());
  const commonDir = readFile(path.join(gitDir, 'commondir'));
  return path.join(commonDir === null ? gitDir : path.resolve(gitDir, commonDir.trim()), 'config');
};

/**
 * Project key for a working directory: the Git `origin` remote, else the repo folder,
 * else the cwd folder. Reads files only; never spawns Git.
 */
export const inferProjectFromCwd = (cwd: string, readFile: ReadTextFile = readTextFile): string | null => {
  const start = path.resolve(cwd);
  for (let dir = start; ; dir = path.dirname(dir)) {
    let config = readFile(path.join(dir, '.git', 'config'));
    if (config === null) {
      const dotGitFile = readFile(path.join(dir, '.git'));
      const configPath = dotGitFile === null ? null : linkedConfigPath(dir, dotGitFile, readFile);
      config = configPath === null ? null : readFile(configPath);
      if (dotGitFile !== null && config === null) {
        return toKey(path.basename(dir));
      }
    }
    if (config !== null) {
      const url = originUrl(config);
      return (url === null ? null : toKey(url)) ?? toKey(path.basename(dir));
    }
    if (path.dirname(dir) === dir) {
      return toKey(path.basename(start));
    }
  }
};
