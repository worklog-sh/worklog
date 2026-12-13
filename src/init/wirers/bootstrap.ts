import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_ARCHIVE_AFTER_DAYS,
  ENV,
  RC_FILE_NAME,
} from '../../core/config/schema.js';
import { loadConfig as defaultLoadConfig, openApp as defaultOpenApp } from '../../core/index.js';
import type { InitOptions, InitRuntime, WireStepResult } from '../types.js';
import { checkSafeTargetPath, writeFileAtomic } from './fs-utils.js';

const PRIVATE_RC_MODE = 0o600;

const DEFAULT_RC_CONTENT = `${JSON.stringify(
  {
    archiveAfterDays: DEFAULT_ARCHIVE_AFTER_DAYS,
    telemetryEnabled: true,
    redact: true,
  },
  null,
  2,
)}\n`;

const pathExists = async (targetPath: string): Promise<boolean> => {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const expandHome = (value: string, homeDir: string): string => {
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(1));
  }
  return value;
};

const resolveRcPath = (runtime: InitRuntime): { readonly rcPath: string; readonly display: string; readonly isCustom: boolean } => {
  const custom = runtime.env[ENV.config]?.trim();
  if (custom !== undefined && custom !== '') {
    return {
      rcPath: path.resolve(runtime.cwd, expandHome(custom, runtime.homeDir)),
      display: custom,
      isCustom: true,
    };
  }
  return {
    rcPath: path.join(runtime.homeDir, RC_FILE_NAME),
    display: `~/${RC_FILE_NAME}`,
    isCustom: false,
  };
};

const formatDisplayPath = (targetPath: string, homeDir: string): string => {
  const rel = path.relative(homeDir, targetPath);
  if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return `~/${rel.split(path.sep).join('/')}`;
  }
  return targetPath;
};

/** Bootstraps ~/.worklogrc (if missing) and initializes the SQLite DB via openApp. */
export const wireBootstrap = async (
  runtime: InitRuntime,
  options: Pick<InitOptions, 'dryRun' | 'dbPath'>,
): Promise<readonly WireStepResult[]> => {
  const dryRun = options.dryRun === true;
  const { rcPath, display: rcDisplay, isCustom } = resolveRcPath(runtime);
  const rcExisted = await pathExists(rcPath);
  const steps: WireStepResult[] = [];

  if (!rcExisted) {
    const rcSafety = await checkSafeTargetPath(rcPath);
    if (!rcSafety.safe) {
      steps.push({
        category: 'config',
        target: `Config (${rcDisplay})`,
        path: rcPath,
        status: 'warning',
        detail: rcSafety.reason,
      });
    } else {
      if (!dryRun) {
        await writeFileAtomic(rcPath, DEFAULT_RC_CONTENT, { maxMode: PRIVATE_RC_MODE });
      }
      steps.push({
        category: 'config',
        target: `Config (${rcDisplay})`,
        path: rcPath,
        status: 'wired',
        detail: dryRun ? 'Would create default config file' : 'Created default config file',
      });
    }
  } else {
    steps.push({
      category: 'config',
      target: `Config (${rcDisplay})`,
      path: rcPath,
      status: 'already_configured',
      detail: 'Existing config preserved',
    });
  }

  const overrides = options.dbPath === undefined ? {} : { dbPath: options.dbPath };
  const loadConfig = runtime.loadConfig
    ?? ((ov) => defaultLoadConfig({ env: runtime.env, homeDir: runtime.homeDir, cwd: runtime.cwd, overrides: ov }));

  // When WORKLOG_CONFIG points to a not-yet-created file under --dry-run, load defaults without it.
  const config = dryRun && isCustom && !rcExisted
    ? defaultLoadConfig({
      env: { ...runtime.env, [ENV.config]: undefined },
      homeDir: runtime.homeDir,
      cwd: runtime.cwd,
      overrides,
    })
    : loadConfig(overrides);

  const dbDisplay = config.dbPath === ':memory:'
    ? ':memory:'
    : formatDisplayPath(config.dbPath, runtime.homeDir);

  if (config.dbPath === ':memory:') {
    if (!dryRun) {
      const openApp = runtime.openApp ?? defaultOpenApp;
      const app = await openApp(config);
      await app.close();
    }
    steps.push({
      category: 'db',
      target: `Database (${dbDisplay})`,
      path: config.dbPath,
      status: 'wired',
      detail: dryRun ? 'Would initialize in-memory database' : 'Initialized in-memory database',
    });
    return steps;
  }

  const dbExisted = await pathExists(config.dbPath);
  if (!dryRun) {
    const openApp = runtime.openApp ?? defaultOpenApp;
    const app = await openApp(config);
    await app.close();
  }

  steps.push({
    category: 'db',
    target: `Database (${dbDisplay})`,
    path: config.dbPath,
    status: dbExisted ? 'already_configured' : 'wired',
    detail: dbExisted
      ? 'Database already initialized'
      : (dryRun ? 'Would initialize SQLite database (WAL)' : 'Initialized SQLite database (WAL)'),
  });

  return steps;
};
