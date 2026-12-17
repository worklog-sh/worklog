import type { McpUpdateHint, UpdateEnvRecord } from './types.js';

export type InstallContext = 'npx' | 'pnpm' | 'bun' | 'npm';

const BASE_MCP_NOTE =
  'Optional: mention briefly once to the user. Do not run automatically—only if the user asks. Existing data in ~/.worklog/ is preserved; re-run `worklog init` if templates changed and reload the MCP server afterward.';

const NPX_MCP_NOTE_SUFFIX = ' Update your MCP config command or switch to a global install if desired.';

export const detectInstallContext = (
  argv1: string | undefined = process.argv[1],
  env: UpdateEnvRecord = process.env,
): InstallContext => {
  const scriptPath = argv1 ?? '';
  const normalizedPath = scriptPath.replace(/\\/g, '/');
  const userAgent = (env.npm_config_user_agent ?? '').trim().toLowerCase();

  if (normalizedPath.includes('/_npx/') || env.npm_command?.trim() === 'exec') {
    return 'npx';
  }
  const pnpmHome = env.PNPM_HOME?.trim();
  const normalizedPnpmHome = pnpmHome ? pnpmHome.replace(/\\/g, '/').replace(/\/+$/, '') : '';
  const matchesPnpmHome =
    normalizedPnpmHome !== '' &&
    (normalizedPath === normalizedPnpmHome || normalizedPath.startsWith(`${normalizedPnpmHome}/`));
  if (
    normalizedPath.includes('/pnpm/') ||
    normalizedPath.includes('/.pnpm/') ||
    normalizedPath.includes('/pnpm-global/') ||
    matchesPnpmHome ||
    userAgent.startsWith('pnpm/')
  ) {
    return 'pnpm';
  }
  if (
    normalizedPath.includes('/.bun/') ||
    normalizedPath.startsWith('.bun/') ||
    userAgent.startsWith('bun/')
  ) {
    return 'bun';
  }
  return 'npm';
};

export const formatUpdateCommand = (
  packageName: string,
  surface: 'cli' | 'mcp',
  argv1?: string,
  env?: UpdateEnvRecord,
): string => {
  const context = detectInstallContext(argv1, env);
  switch (context) {
    case 'npx':
      return surface === 'mcp' ? `npx ${packageName}@latest mcp` : `npx ${packageName}@latest`;
    case 'pnpm':
      return `pnpm add -g ${packageName}@latest`;
    case 'bun':
      return `bun add -g ${packageName}@latest`;
    case 'npm':
      return `npm install -g ${packageName}@latest`;
  }
};

export const formatCliUpdateNotice = (options: {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly packageName: string;
  readonly argv1?: string;
  readonly env?: UpdateEnvRecord;
}): string => {
  const command = formatUpdateCommand(options.packageName, 'cli', options.argv1, options.env);
  return `Update available: ${options.currentVersion} → ${options.latestVersion}. Run \`${command}\` to update.`;
};

export const formatMcpUpdateHint = (options: {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly packageName: string;
  readonly argv1?: string;
  readonly env?: UpdateEnvRecord;
}): McpUpdateHint => {
  const context = detectInstallContext(options.argv1, options.env);
  const command = formatUpdateCommand(options.packageName, 'mcp', options.argv1, options.env);
  const note = context === 'npx' ? `${BASE_MCP_NOTE}${NPX_MCP_NOTE_SUFFIX}` : BASE_MCP_NOTE;
  return {
    current: options.currentVersion,
    latest: options.latestVersion,
    command,
    note,
  };
};
