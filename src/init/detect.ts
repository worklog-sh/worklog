import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveHooksDir as defaultResolveHooksDir } from '../hooks/index.js';
import type {
  DetectedAntigravity,
  DetectedClaudeCode,
  DetectedCopilot,
  DetectedCopilotCli,
  DetectedCursor,
  DetectedEnvironment,
  DetectedGemini,
  DetectedGit,
  DetectedMcpTarget,
  DetectedVsCodeMcpTarget,
  GitCommandResult,
  InitRuntime,
} from './types.js';

const GIT_TIMEOUT_MS = 3000;
const WIN32_EXTS = ['.cmd', '.exe', '.bat', ''];

type VsCodeEdition = {
  readonly name: string;
  readonly appDir: string;
  readonly extDir: string;
};

const VSCODE_EDITIONS: readonly VsCodeEdition[] = [
  { name: 'VS Code Copilot MCP', appDir: 'Code', extDir: '.vscode' },
  { name: 'VS Code Insiders Copilot MCP', appDir: 'Code - Insiders', extDir: '.vscode-insiders' },
];

const expandHome = (value: string, homeDir: string): string => {
  if (value === '~') {
    return homeDir;
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(2));
  }
  return value;
};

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

const hasVsCodeCopilotExtension = async (homeDir: string, extDir: string): Promise<boolean> => {
  const extensionsDir = path.join(homeDir, extDir, 'extensions');
  try {
    const entries = await fs.readdir(extensionsDir);
    return entries.some((entry) => entry.toLowerCase().includes('copilot'));
  } catch {
    return false;
  }
};

const resolveVsCodeMcpTarget = (
  edition: VsCodeEdition,
  homeDir: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): DetectedVsCodeMcpTarget => {
  if (platform === 'darwin') {
    return {
      label: `${edition.name} (~/Library/Application Support/${edition.appDir}/User/mcp.json)`,
      path: path.join(homeDir, 'Library', 'Application Support', edition.appDir, 'User', 'mcp.json'),
    };
  }
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim();
    if (appData !== undefined && appData !== '') {
      return {
        label: `${edition.name} (%APPDATA%\\${edition.appDir}\\User\\mcp.json)`,
        path: path.join(appData, edition.appDir, 'User', 'mcp.json'),
      };
    }
    return {
      label: `${edition.name} (~/AppData/Roaming/${edition.appDir}/User/mcp.json)`,
      path: path.join(homeDir, 'AppData', 'Roaming', edition.appDir, 'User', 'mcp.json'),
    };
  }
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfigHome !== undefined && xdgConfigHome !== '') {
    const resolvedXdg = path.resolve(cwd, expandHome(xdgConfigHome, homeDir));
    return {
      label: `${edition.name} (${resolvedXdg}/${edition.appDir}/User/mcp.json)`,
      path: path.join(resolvedXdg, edition.appDir, 'User', 'mcp.json'),
    };
  }
  return {
    label: `${edition.name} (~/.config/${edition.appDir}/User/mcp.json)`,
    path: path.join(homeDir, '.config', edition.appDir, 'User', 'mcp.json'),
  };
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
  cwd: string,
  baseDir: string,
  inRepo: boolean,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Promise<DetectedCopilot> => {
  const instructionsPath = path.join(baseDir, '.github', 'copilot-instructions.md');
  const [hasInstructions, ...editionMatches] = await Promise.all([
    pathExists(instructionsPath),
    ...VSCODE_EDITIONS.map((edition) => hasVsCodeCopilotExtension(homeDir, edition.extDir)),
  ]);

  const mcpTargets = VSCODE_EDITIONS
    .filter((_, index) => editionMatches[index] === true)
    .map((edition) => resolveVsCodeMcpTarget(edition, homeDir, cwd, env, platform));

  const detected = hasInstructions || mcpTargets.length > 0;
  const canWriteRepoFile = inRepo || hasInstructions;
  return {
    detected,
    mcpTargets,
    ...(canWriteRepoFile ? { instructionsPath } : {}),
  };
};

const detectCopilotCli = async (
  homeDir: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  hasBinary: boolean,
): Promise<DetectedCopilotCli> => {
  const copilotHome = env.COPILOT_HOME?.trim();
  const isDefaultHome = copilotHome === undefined || copilotHome === '';
  const configDir = isDefaultHome
    ? path.join(homeDir, '.copilot')
    : path.resolve(cwd, expandHome(copilotHome, homeDir));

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

const realpathIfRegularFile = async (targetPath: string): Promise<string | undefined> => {
  try {
    const stat = await fs.lstat(targetPath);
    if (!stat.isFile()) {
      return undefined;
    }
    return await fs.realpath(targetPath);
  } catch {
    return undefined;
  }
};

const realpathIfExists = async (targetPath: string): Promise<string | undefined> => {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return undefined;
  }
};

const detectT3AntigravityMcpTargets = async (
  homeDir: string,
  globalMcpRealPath: string | undefined,
): Promise<readonly DetectedMcpTarget[]> => {
  const providersDir = path.join(homeDir, '.t3', 'userdata', 'providers', 'antigravity');
  let entries: string[];
  try {
    entries = (await fs.readdir(providersDir)).sort();
  } catch {
    return [];
  }

  const candidatePaths: Array<{ readonly id: string; readonly mcpPath: string }> = [];
  for (const entry of entries) {
    const configDir = path.join(providersDir, entry, 'config');
    try {
      const stat = await fs.lstat(configDir);
      if (!stat.isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }
    const mcpPath = path.join(configDir, 'mcp_config.json');
    if (globalMcpRealPath !== undefined) {
      const candidateRealPath = await realpathIfExists(mcpPath);
      if (candidateRealPath === globalMcpRealPath) {
        continue;
      }
    }
    candidatePaths.push({ id: entry, mcpPath });
  }

  return candidatePaths.map(({ id, mcpPath }) => ({
    label: candidatePaths.length === 1
      ? 'Antigravity MCP (T3 Code)'
      : `Antigravity MCP (T3 Code ${id.slice(0, 8)})`,
    path: mcpPath,
    allowedRoot: homeDir,
  }));
};

const detectAntigravity = async (
  homeDir: string,
  hasBinary: boolean,
): Promise<DetectedAntigravity> => {
  const homeGeminiConfigDir = path.join(homeDir, '.gemini', 'config');
  const homeAntigravityDir = path.join(homeDir, '.gemini', 'antigravity');
  const globalMcpPath = path.join(homeGeminiConfigDir, 'mcp_config.json');
  const globalSkillsDir = path.join(homeGeminiConfigDir, 'skills');
  const skillPath = path.join(globalSkillsDir, 'worklog', 'SKILL.md');

  const [hasAntigravityDir, hasGlobalMcp, hasGlobalSkills, globalMcpRealPath] = await Promise.all([
    pathExists(homeAntigravityDir),
    pathExists(globalMcpPath),
    pathExists(globalSkillsDir),
    realpathIfRegularFile(globalMcpPath),
  ]);

  const t3Targets = await detectT3AntigravityMcpTargets(homeDir, globalMcpRealPath);
  const detected = hasBinary || hasAntigravityDir || hasGlobalMcp || hasGlobalSkills || t3Targets.length > 0;
  const mcpTargets: readonly DetectedMcpTarget[] = detected
    ? [
        {
          label: 'Antigravity MCP (~/.gemini/config/mcp_config.json)',
          path: globalMcpPath,
          allowedRoot: homeDir,
        },
        ...t3Targets,
      ]
    : [];

  return {
    detected,
    mcpTargets,
    skillPath,
  };
};

/** Deterministically detects Git, WorkLog binary, and supported AI coding tools. */
export const detectEnvironment = async (runtime: InitRuntime): Promise<DetectedEnvironment> => {
  const findBinary = runtime.findBinary ?? defaultFindBinary;
  const platform = runtime.platform ?? process.platform;
  const [git, worklogBin, cursorBin, claudeBin, copilotBin, geminiBin, agyBin, antigravityBin] = await Promise.all([
    detectGit(runtime),
    findBinary('worklog', runtime.env),
    findBinary('cursor', runtime.env),
    findBinary('claude', runtime.env),
    findBinary('copilot', runtime.env),
    findBinary('gemini', runtime.env),
    findBinary('agy', runtime.env),
    findBinary('antigravity', runtime.env),
  ]);

  const baseDir = git.root ?? runtime.cwd;
  const [cursor, claudeCode, copilot, copilotCli, gemini, antigravity] = await Promise.all([
    detectCursor(runtime.homeDir, git.root, cursorBin !== null),
    detectClaudeCode(runtime.homeDir, git.root, claudeBin !== null),
    detectCopilot(runtime.homeDir, runtime.cwd, baseDir, git.inRepo, runtime.env, platform),
    detectCopilotCli(runtime.homeDir, runtime.cwd, runtime.env, copilotBin !== null),
    detectGemini(runtime.homeDir, git.root, geminiBin !== null),
    detectAntigravity(runtime.homeDir, agyBin !== null || antigravityBin !== null),
  ]);

  return {
    git,
    worklogOnPath: worklogBin !== null,
    cursor,
    claudeCode,
    copilot,
    copilotCli,
    gemini,
    antigravity,
  };
};
