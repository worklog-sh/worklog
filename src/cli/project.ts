import { execFile } from 'node:child_process';
import path from 'node:path';
import type { AppContext } from '../core/app.js';
import type { WorkLogConfig } from '../core/config/index.js';
import { readGitBranch } from '../core/git-branch.js';
import { ValidationError } from '../storage/errors.js';
import { normalizeProjectKey } from '../storage/project-key.js';
import { CliError, UsageError } from './errors.js';
import type { CommandContext, ParsedArgs } from './types.js';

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

/** Reads repo root and origin URL in parallel, plus branch from .git/HEAD; no Git yields {}, a timeout throws CliError. */
export const readGitInfo = async (
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  timeout: number = GIT_TIMEOUT_MS,
): Promise<GitInfo> => {
  const [root, remoteUrl] = await Promise.all([
    git(['rev-parse', '--show-toplevel'], cwd, env, timeout),
    git(['config', '--get', 'remote.origin.url'], cwd, env, timeout),
  ]);
  if (root === undefined) {
    return {};
  }
  const branch = readGitBranch(cwd) ?? undefined;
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

export const optionalText = (values: ParsedArgs['values'], name: string): string | undefined => {
  const value = values[name];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    throw new UsageError(`--${name} cannot be empty.`);
  }
  return trimmed;
};

const isNormalizable = (raw: string): boolean => {
  try {
    normalizeProjectKey(raw);
    return true;
  } catch (error) {
    if (error instanceof ValidationError) {
      return false;
    }
    throw error;
  }
};

/** Drops an unusable remote, then checks the project name can become a key. */
export const checkProject = (resolved: ResolvedProject): ResolvedProject => {
  const { remoteUrl, ...withoutRemote } = resolved;
  const usable: ResolvedProject = remoteUrl !== undefined && isNormalizable(remoteUrl) ? resolved : withoutRemote;
  if (usable.remoteUrl === undefined && !isNormalizable(usable.project)) {
    throw new UsageError(resolved.source === 'flag'
      ? '--project must contain at least one ASCII letter or digit.'
      : 'Could not derive a project name here; pass --project <name>.');
  }
  return usable;
};

/** Resolves and validates the target project from --project, Git, defaultProject, or cwd. */
export const resolveCliProject = async (
  ctx: Pick<CommandContext, 'cwd' | 'env'>,
  options: { readonly flag?: string; readonly defaultProject?: string },
): Promise<ResolvedProject> => {
  const gitInfo = options.flag === undefined ? await readGitInfo(ctx.cwd, ctx.env) : {};
  return checkProject(resolveProject({
    ...(options.flag === undefined ? {} : { flag: options.flag }),
    git: gitInfo,
    ...(options.defaultProject === undefined ? {} : { defaultProject: options.defaultProject }),
    cwd: ctx.cwd,
  }));
};

/** Uses --branch when given; auto-detects from cwd only when not targeting an external --project/--thread. */
export const resolveCliBranch = (
  branchFlag: string | undefined,
  target: Pick<ResolvedProject, 'source' | 'branch'> | null,
  cwd: string,
): string | undefined => {
  if (branchFlag !== undefined) {
    return branchFlag;
  }
  if (target === null || target.source === 'flag') {
    return undefined;
  }
  return target.branch ?? readGitBranch(cwd) ?? undefined;
};

/** Loads config, opens AppContext, runs work, and always closes storage. */
export const withApp = async <T>(
  ctx: CommandContext,
  dbPath: string | undefined,
  work: (app: AppContext, config: WorkLogConfig) => Promise<T>,
): Promise<T> => {
  const config = ctx.loadConfig(dbPath === undefined ? {} : { dbPath });
  const app = await ctx.openApp(config);
  try {
    return await work(app, config);
  } finally {
    await app.close();
  }
};
