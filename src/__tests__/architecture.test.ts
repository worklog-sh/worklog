import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRIVER_IMPORT = /\bfrom\s+['"](better-sqlite3|node:sqlite|sqlite3)['"]|import\(\s*['"](better-sqlite3|node:sqlite|sqlite3)['"]\s*\)/;
const ALLOWED_DIR = path.join(SRC_ROOT, 'storage', 'sqlite');

const productionSources = (directory: string): string[] => {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : productionSources(fullPath);
    }
    return entry.name.endsWith('.ts') ? [fullPath] : [];
  });
};

describe('architecture', () => {
  it('imports the SQLite driver only from src/storage/sqlite', () => {
    const offenders = productionSources(SRC_ROOT)
      .filter((file) => !file.startsWith(`${ALLOWED_DIR}${path.sep}`))
      .filter((file) => DRIVER_IMPORT.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_ROOT, file));

    expect(offenders).toEqual([]);
  });

  it('keeps storage construction in the composition root and SQLite out of the CLI', () => {
    const outsideStorage = productionSources(SRC_ROOT)
      .filter((file) => !file.startsWith(`${path.join(SRC_ROOT, 'storage')}${path.sep}`));
    const constructs = outsideStorage
      .filter((file) => /\b(openStorage|createStorageAdapter)\s*\(|new\s+\w*StorageAdapter\s*\(/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_ROOT, file));
    expect(constructs).toEqual([path.join('core', 'app.ts')]);

    const cliSqlite = productionSources(path.join(SRC_ROOT, 'cli'))
      .filter((file) => /storage\/(sqlite|index)|storage\/open/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_ROOT, file));
    expect(cliSqlite).toEqual([]);
  });

  it('hardcodes no URLs or tokens in production sources or package.json', () => {
    const files = [...productionSources(SRC_ROOT), path.join(SRC_ROOT, '..', 'package.json')];
    const offenders = files
      .filter((file) => /https?:\/\/|\b(gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_]{10,}/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_ROOT, file));
    expect(offenders).toEqual([]);
  });
});
