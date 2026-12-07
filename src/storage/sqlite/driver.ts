import type BetterSqlite3 from 'better-sqlite3';
import { ConnectionError } from '../errors.js';

export type DatabaseConstructor = typeof BetterSqlite3;
export type Database = BetterSqlite3.Database;
export type Statement = BetterSqlite3.Statement;

/** better-sqlite3 v13 crashes the process when loaded on older Node.js releases. */
export const MIN_NODE_VERSION: readonly [number, number, number] = [22, 14, 0];

export const isSupportedNodeVersion = (version: string): boolean => {
  const parts = version.replace(/^v/, '').split('.').map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < MIN_NODE_VERSION.length; index += 1) {
    const actual = parts[index] ?? 0;
    const required = MIN_NODE_VERSION[index] ?? 0;
    if (actual !== required) {
      return actual > required;
    }
  }
  return true;
};

let driver: DatabaseConstructor | undefined;

/** The only runtime import of the SQLite driver; loaded lazily so failures surface from init(). */
export const loadDriver = async (): Promise<DatabaseConstructor> => {
  if (!isSupportedNodeVersion(process.versions.node)) {
    throw new ConnectionError(
      `WorkLog's SQLite storage requires Node.js ${MIN_NODE_VERSION.join('.')} or newer.`,
    );
  }
  if (driver !== undefined) {
    return driver;
  }

  try {
    const module = await import('better-sqlite3');
    driver = module.default;
    return driver;
  } catch (cause) {
    throw new ConnectionError(
      'The SQLite native module failed to load. Reinstall WorkLog for this Node.js version.',
      { cause },
    );
  }
};
