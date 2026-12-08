import { execFile } from 'node:child_process';
import path from 'node:path';
import { CliError } from './errors.js';

export const GIT_TIMEOUT_MS = 3000;

export type GitInfo = {
  readonly root?: string;
  readonly remoteUrl?: string;
  /** Omitted on detached HEAD. */
  readonly branch?: string;
};

export type ProjectSource = 'flag' | 'git' | 'default' | 'cwd';

export type ResolvedProject = {
  readonly project: string;
  readonly remoteUrl?: string;
  readonly branch?: string;
  readonly source: ProjectSource;
};

const git = (args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number): Promise<string | undefined> => {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, env, timeout, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      // A timeout must not look like "not a repo", or the note lands in the wrong project.
      if (error?.killed === true) {
        reject(new CliError('Could not read Git info in time; pass --project <name>.', { cause: error }));
        return;
      }
      const value = stdout.trim();
      resolve(error === null && value !== '' ? value : undefined);
    });
  });
};

/** Reads repo root, origin URL, and branch in parallel; no Git or not a repo yields {}, a timeout throws CliError. */
export const readGitInfo = async (
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  timeout: number = GIT_TIMEOUT_MS,
): Promise<GitInfo> => {
  const [root, remoteUrl, branch] = await Promise.all([
    git(['rev-parse', '--show-toplevel'], cwd, env, timeout),
    git(['config', '--get', 'remote.origin.url'], cwd, env, timeout),
    git(['symbolic-ref', '--short', '-q', 'HEAD'], cwd, env, timeout),
  ]);
  if (root === undefined) {
    return {};
  }
  return {
    root,
    ...(remoteUrl === undefined ? {} : { remoteUrl }),
    ...(branch === undefined ? {} : { branch }),
  };
};

/** --project > Git (origin URL, then root folder) > defaultProject > cwd folder name. */
export const resolveProject = (input: {
  readonly flag?: string;
  readonly git: GitInfo;
  readonly defaultProject?: string;
  readonly cwd: string;
}): ResolvedProject => {
  if (input.flag !== undefined) {
    return { project: input.flag, source: 'flag' };
  }
  if (input.git.root !== undefined) {
    return {
      project: path.basename(input.git.root),
      ...(input.git.remoteUrl === undefined ? {} : { remoteUrl: input.git.remoteUrl }),
      ...(input.git.branch === undefined ? {} : { branch: input.git.branch }),
      source: 'git',
    };
  }
  if (input.defaultProject !== undefined) {
    return { project: input.defaultProject, source: 'default' };
  }
  return { project: path.basename(path.resolve(input.cwd)), source: 'cwd' };
};
