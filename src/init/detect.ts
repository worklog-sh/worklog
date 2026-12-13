import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveHooksDir as defaultResolveHooksDir } from '../hooks/installer.js';
import type {
  DetectedClaudeCode,
  DetectedCopilot,
  DetectedCopilotCli,
  DetectedCursor,
  DetectedEnvironment,
  DetectedGemini,
  DetectedGit,
  GitCommandResult,
  InitRuntime,
} from './types.js';

const GIT_TIMEOUT_MS = 3000;
const WIN32_EXTS = ['.cmd', '.exe', '.bat', ''];

const pathExists = async (targetPath: string): Promise<boolean> => {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const isExecutable = async (filePath: string): Promise<boolean> => {
  try {
    const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK;
    await fs.access(filePath, mode);
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
};

/** Locates an executable on PATH without spawning a shell. */
export const defaultFindBinary = async (
  name: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> => {
  const pathVar = env.PATH ?? env.Path ?? '';
  if (pathVar === '') {
    return null;
  }
  const dirs = pathVar.split(path.delimiter).filter((dir) => dir !== '');
  const candidates = process.platform === 'win32' ? WIN32_EXTS.map((ext) => `${name}${ext}`) : [name];

  for (const dir of dirs) {
    for (const candidate of candidates) {
      const fullPath = path.join(dir, candidate);
      if (await isExecutable(fullPath)) {
        return fullPath;
      }
    }
  }
  return null;
};

const defaultRunGit = (
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<GitCommandResult> => {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      { cwd, env: env as NodeJS.ProcessEnv, timeout: GIT_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        if (error === null) {
          resolve({ ok: true, stdout: stdout.trim() });
          return;
        }
        resolve({ ok: false, stdout: stdout.trim() });
      },
    );
  });
};

const hasVsCodeCopilotExtension = async (homeDir: string): Promise<boolean> => {
  const extensionsDir = path.join(homeDir, '.vscode', 'extensions');
  try {
    const entries = await fs.readdir(extensionsDir);
    return entries.some((entry) => entry.toLowerCase().includes('copilot'));
  } catch {
    return false;
  }
};

const detectGit = async (runtime: InitRuntime): Promise<DetectedGit> => {
  const runGit = runtime.runGit ?? ((args, cwd) => defaultRunGit(args, cwd, runtime.env));
  const toplevel = await runGit(['rev-parse', '--show-toplevel'], runtime.cwd);
  if (!toplevel.ok || toplevel.stdout === '') {
    return { inRepo: false, isTrackedHooksPath: false };
  }

  const root = path.resolve(toplevel.stdout);
  const resolveHooks = runtime.resolveHooksDir ?? defaultResolveHooksDir;
  try {
    const resolved = await resolveHooks(root);
    return {
      inRepo: true,
      root,
      hooksDir: resolved.hooksDir,
      isTrackedHooksPath: resolved.isTrackedHooksPath,
    };
  } catch {
    return { inRepo: true, root, isTrackedHooksPath: false };
  }
};

const detectCursor = async (
  homeDir: string,
  repoRoot: string | undefined,
  hasBinary: boolean,
): Promise<DetectedCursor> => {
  const homeCursorDir = path.join(homeDir, '.cursor');
  const repoCursorDir = repoRoot === undefined ? undefined : path.join(repoRoot, '.cursor');
  const [hasHomeDir, hasRepoDir] = await Promise.all([
    pathExists(homeCursorDir),
    repoCursorDir === undefined ? Promise.resolve(false) : pathExists(repoCursorDir),
  ]);

  const detected = hasHomeDir || hasRepoDir || hasBinary;
  const mcpPath = path.join(homeCursorDir, 'mcp.json');
  const rulesPath = repoRoot === undefined
    ? undefined
    : path.join(repoRoot, '.cursor', 'rules', 'worklog.mdc');

  return {
    detected,
    mcpPath,
    ...(rulesPath === undefined ? {} : { rulesPath }),
  };
};

const detectClaudeCode = async (
  homeDir: string,
  repoRoot: string | undefined,
  hasBinary: boolean,
): Promise<DetectedClaudeCode> => {
  const homeClaudeJson = path.join(homeDir, '.claude.json');
  const homeClaudeDir = path.join(homeDir, '.claude');
  const repoMcpJson = repoRoot === undefined ? undefined : path.join(repoRoot, '.mcp.json');

  const [hasHomeJson, hasHomeDir, hasRepoMcp] = await Promise.all([
    pathExists(homeClaudeJson),
    pathExists(homeClaudeDir),
    repoMcpJson === undefined ? Promise.resolve(false) : pathExists(repoMcpJson),
  ]);

  return {
    detected: hasHomeJson || hasHomeDir || hasRepoMcp || hasBinary,
    mcpPath: homeClaudeJson,
  };
};

const detectCopilot = async (
  homeDir: string,
  baseDir: string,
  inRepo: boolean,
  hasCodeBinary: boolean,
): Promise<DetectedCopilot> => {
  const githubDir = path.join(baseDir, '.github');
  const instructionsPath = path.join(githubDir, 'copilot-instructions.md');
  const [hasInstructions, hasGithubDir, hasCopilotExt] = await Promise.all([
    pathExists(instructionsPath),
    pathExists(githubDir),
    hasCodeBinary ? hasVsCodeCopilotExtension(homeDir) : Promise.resolve(false),
  ]);

  const detected = hasInstructions || hasGithubDir || hasCopilotExt;
  const canWriteRepoFile = inRepo || hasGithubDir;
  return {
    detected,
    ...(canWriteRepoFile ? { instructionsPath } : {}),
  };
};

const detectCopilotCli = async (
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>,
  hasBinary: boolean,
): Promise<DetectedCopilotCli> => {
  const copilotHome = env.COPILOT_HOME?.trim();
  const isDefaultHome = copilotHome === undefined || copilotHome === '';
  const configDir = isDefaultHome ? path.join(homeDir, '.copilot') : path.resolve(copilotHome);

  return {
    detected: hasBinary || await pathExists(configDir),
    displayDir: isDefaultHome ? '~/.copilot' : configDir,
    mcpPath: path.join(configDir, 'mcp-config.json'),
    skillPath: path.join(configDir, 'skills', 'worklog', 'SKILL.md'),
  };
};

const detectGemini = async (
  homeDir: string,
  repoRoot: string | undefined,
  hasBinary: boolean,
): Promise<DetectedGemini> => {
  const homeGeminiDir = path.join(homeDir, '.gemini');
  const repoGeminiDir = repoRoot === undefined ? undefined : path.join(repoRoot, '.gemini');
  const repoGeminiMd = repoRoot === undefined ? undefined : path.join(repoRoot, 'GEMINI.md');

  const [hasHomeDir, hasRepoDir, hasRepoMd] = await Promise.all([
    pathExists(homeGeminiDir),
    repoGeminiDir === undefined ? Promise.resolve(false) : pathExists(repoGeminiDir),
    repoGeminiMd === undefined ? Promise.resolve(false) : pathExists(repoGeminiMd),
  ]);

  const useRepoFile = repoGeminiMd !== undefined && (hasRepoMd || hasRepoDir);
  return {
    detected: hasHomeDir || hasRepoDir || hasRepoMd || hasBinary,
    instructionsPath: useRepoFile ? repoGeminiMd : path.join(homeGeminiDir, 'GEMINI.md'),
  };
};

/** Deterministically detects Git, WorkLog binary, and supported AI coding tools. */
export const detectEnvironment = async (runtime: InitRuntime): Promise<DetectedEnvironment> => {
  const findBinary = runtime.findBinary ?? defaultFindBinary;
  const [git, worklogBin, cursorBin, claudeBin, codeBin, copilotBin, geminiBin] = await Promise.all([
    detectGit(runtime),
    findBinary('worklog', runtime.env),
    findBinary('cursor', runtime.env),
    findBinary('claude', runtime.env),
    findBinary('code', runtime.env),
    findBinary('copilot', runtime.env),
    findBinary('gemini', runtime.env),
  ]);

  const baseDir = git.root ?? runtime.cwd;
  const [cursor, claudeCode, copilot, copilotCli, gemini] = await Promise.all([
    detectCursor(runtime.homeDir, git.root, cursorBin !== null),
    detectClaudeCode(runtime.homeDir, git.root, claudeBin !== null),
    detectCopilot(runtime.homeDir, baseDir, git.inRepo, codeBin !== null),
    detectCopilotCli(runtime.homeDir, runtime.env, copilotBin !== null),
    detectGemini(runtime.homeDir, git.root, geminiBin !== null),
  ]);

  return {
    git,
    worklogOnPath: worklogBin !== null,
    cursor,
    claudeCode,
    copilot,
    copilotCli,
    gemini,
  };
};
