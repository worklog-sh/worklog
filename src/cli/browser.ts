import { spawn, type ChildProcess } from 'node:child_process';

export type BrowserSpawn = (
  command: string,
  args: readonly string[],
  options: { detached: true; stdio: 'ignore' },
) => Pick<ChildProcess, 'on' | 'unref'>;

export type OpenBrowserOptions = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly spawnImpl?: BrowserSpawn;
};

export type BrowserLaunchSpec = {
  readonly command: string;
  readonly args: readonly string[];
};

const TRUTHY_CI = new Set(['1', 'true']);

export const isHeadlessEnv = (
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): boolean => {
  const ci = env.CI?.trim().toLowerCase();
  if (ci !== undefined && TRUTHY_CI.has(ci)) {
    return true;
  }
  if (Boolean(env.SSH_CONNECTION?.trim()) || Boolean(env.SSH_TTY?.trim())) {
    return true;
  }
  if (platform === 'linux' && !env.DISPLAY?.trim() && !env.WAYLAND_DISPLAY?.trim()) {
    return true;
  }
  return false;
};

export const browserLaunchSpec = (
  url: string,
  platform: NodeJS.Platform = process.platform,
): BrowserLaunchSpec => {
  if (platform === 'darwin') {
    return { command: 'open', args: [url] };
  }
  if (platform === 'win32') {
    return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  }
  return { command: 'xdg-open', args: [url] };
};

const isSafeHttpUrl = (raw: string): boolean => {
  if (raw === '' || /[\u0000-\u001F\u007F\s]/.test(raw)) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

/** Best-effort browser launch; returns false for non-http(s) URLs, headless envs, or launch failure. */
export const openUrlInBrowser = (url: string, options: OpenBrowserOptions = {}): boolean => {
  if (!isSafeHttpUrl(url)) {
    return false;
  }
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (isHeadlessEnv(env, platform)) {
    return false;
  }

  const spec = browserLaunchSpec(url, platform);
  const spawnImpl = options.spawnImpl ?? spawn;
  try {
    const child = spawnImpl(spec.command, spec.args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {
      // Fall back silently to the printed URL when no browser launcher exists.
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
};
