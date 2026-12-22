import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const GITHUB_ROOT = path.join(REPO_ROOT, '.github');
const SKILLS_ROOT = path.join(GITHUB_ROOT, 'skills');
const ALLOWED_SQLITE_DIR = path.join(SRC_ROOT, 'storage', 'sqlite');

const DRIVER_IMPORT = /\bfrom\s+['"](better-sqlite3|node:sqlite|sqlite3)['"]|import\(\s*['"](better-sqlite3|node:sqlite|sqlite3)['"]\s*\)/;
const RELATIVE_IMPORT = /\bfrom\s+['"](\.\.?\/[^'"]+)['"]|import\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g;
const IGNORED_DIRS = new Set(['.git', '.cursor', 'node_modules', 'dist']);
const NON_INDEXED_CHILD_DIRS = new Set(['__tests__', 'fixtures']);
const MAX_FOLDER_README_LINES = 50;

const productionSources = (directory: string): string[] => {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : productionSources(fullPath);
    }
    return entry.name.endsWith('.ts') ? [fullPath] : [];
  });
};

const repoDirectories = (directory: string): string[] => {
  const children = fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !IGNORED_DIRS.has(entry.name))
    .map((entry) => path.join(directory, entry.name));
  return [directory, ...children.flatMap(repoDirectories)];
};

const relativeImportsIn = (file: string): string[] => {
  const source = fs.readFileSync(file, 'utf8');
  return Array.from(source.matchAll(RELATIVE_IMPORT), (match) => match[1] ?? match[2] ?? '');
};

const FORBIDDEN_ADAPTER_STORAGE = /^storage\/(sqlite(?:\/|$)|index(?:\.js)?$|open(?:\.js)?$)/;

const resolvedSrcImports = (file: string): string[] => {
  return relativeImportsIn(file)
    .map((specifier) => path.resolve(path.dirname(file), specifier))
    .map((resolved) => path.relative(SRC_ROOT, resolved))
    .filter((rel) => !rel.startsWith('..') && !path.isAbsolute(rel))
    .map(toPosix);
};

const importedTopLayers = (file: string): string[] => {
  return resolvedSrcImports(file).map((rel) => rel.split('/')[0] ?? '');
};

const toPosix = (value: string): string => value.split(path.sep).join('/');

// GitHub renders .github/README.md ahead of root README.md, so .github uses OVERVIEW.md instead.
const folderDocPath = (dir: string): string => {
  return path.join(dir, dir === GITHUB_ROOT ? 'OVERVIEW.md' : 'README.md');
};

describe('architecture', () => {
  it('imports the SQLite driver only from src/storage/sqlite', () => {
    const offenders = productionSources(SRC_ROOT)
      .filter((file) => !file.startsWith(`${ALLOWED_SQLITE_DIR}${path.sep}`))
      .filter((file) => DRIVER_IMPORT.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_ROOT, file));

    expect(offenders).toEqual([]);
  });

  it('keeps storage construction in the composition root and SQLite out of adapters', () => {
    const outsideStorage = productionSources(SRC_ROOT)
      .filter((file) => !file.startsWith(`${path.join(SRC_ROOT, 'storage')}${path.sep}`));
    const constructs = outsideStorage
      .filter((file) => /\b(openStorage|createStorageAdapter)\s*\(|new\s+\w*StorageAdapter\s*\(/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_ROOT, file));
    expect(constructs).toEqual([path.join('core', 'app.ts')]);

    const adapterDirs = ['cli', 'mcp', 'hooks'];
    const adapterOffenders = adapterDirs.flatMap((dir) => productionSources(path.join(SRC_ROOT, dir)))
      .filter((file) => resolvedSrcImports(file).some((target) => FORBIDDEN_ADAPTER_STORAGE.test(target)))
      .map((file) => toPosix(path.relative(SRC_ROOT, file)));
    expect(adapterOffenders).toEqual([]);
  });

  it('enforces unidirectional layer imports', () => {
    const forbiddenByLayer: Record<string, Set<string>> = {
      core: new Set(['cli', 'mcp', 'hooks']),
      storage: new Set(['core', 'cli', 'mcp', 'hooks']),
      mcp: new Set(['cli']),
    };

    const offenders = Object.entries(forbiddenByLayer).flatMap(([layer, forbidden]) => {
      return productionSources(path.join(SRC_ROOT, layer)).flatMap((file) => {
        const badTargets = importedTopLayers(file).filter((target) => forbidden.has(target));
        return badTargets.map((target) => `${toPosix(path.relative(SRC_ROOT, file))} -> ${target}`);
      });
    });

    expect(offenders).toEqual([]);
  });

  it('hardcodes no URLs or tokens in production sources or package.json', () => {
    const PUBLIC_URL_FILES = new Set([
      'src/core/nudges/types.ts',
      'src/core/telemetry/constants.ts',
      'src/core/updates/types.ts',
      'src/cli/commands/feedback.ts',
      'src/cli/commands/cloud.ts',
    ]);
    const files = [...productionSources(SRC_ROOT), path.join(REPO_ROOT, 'package.json')];
    const offenders = files
      .filter((file) => {
        const rel = toPosix(path.relative(REPO_ROOT, file));
        const content = fs.readFileSync(file, 'utf8');
        if (/\b(gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_]{10,}/.test(content)) {
          return true;
        }
        if (rel === 'package.json') {
          const allowedUrl = /^https:\/\/github\.com\/worklog-sh\/worklog(?:\.git|[/?#]|$)/;
          const urls = content.match(/https?:\/\/[^\s"'`<>]+/g) ?? [];
          return urls.some((url) => !allowedUrl.test(url));
        }
        return !PUBLIC_URL_FILES.has(rel) && /https?:\/\//.test(content);
      })
      .map((file) => toPosix(path.relative(REPO_ROOT, file)));
    expect(offenders).toEqual([]);
  });

  it('requires every folder to have a README.md (OVERVIEW.md in .github, SKILL.md in skills) within the line budget', () => {
    const missing: string[] = [];
    const oversized: string[] = [];

    for (const dir of repoDirectories(REPO_ROOT)) {
      const isSkillFolder = path.dirname(dir) === SKILLS_ROOT;
      const docPath = folderDocPath(dir);
      const skillPath = path.join(dir, 'SKILL.md');
      const hasDoc = fs.existsSync(docPath) || (isSkillFolder && fs.existsSync(skillPath));
      if (!hasDoc) {
        missing.push(toPosix(path.relative(REPO_ROOT, dir)) || '.');
        continue;
      }
      if (dir !== REPO_ROOT && fs.existsSync(docPath)) {
        const lines = fs.readFileSync(docPath, 'utf8').trimEnd().split(/\r?\n/).length;
        if (lines > MAX_FOLDER_README_LINES) {
          oversized.push(`${toPosix(path.relative(REPO_ROOT, docPath))} (${lines} lines)`);
        }
      }
    }

    expect(missing).toEqual([]);
    expect(oversized).toEqual([]);
  });

  it('forbids .github/README.md so GitHub renders the root README.md on the repository page', () => {
    expect(fs.existsSync(path.join(GITHUB_ROOT, 'README.md'))).toBe(false);
  });

  it('lists every direct non-test child folder in its parent folder doc', () => {
    const missingEntries: string[] = [];

    for (const dir of repoDirectories(REPO_ROOT)) {
      const docPath = folderDocPath(dir);
      if (!fs.existsSync(docPath)) {
        continue;
      }
      const content = fs.readFileSync(docPath, 'utf8');
      const childDirs = fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !IGNORED_DIRS.has(entry.name) && !NON_INDEXED_CHILD_DIRS.has(entry.name))
        .map((entry) => entry.name);

      for (const child of childDirs) {
        if (!content.includes(`${child}/`)) {
          const relDoc = toPosix(path.relative(REPO_ROOT, docPath));
          missingEntries.push(`${relDoc} missing ${child}/`);
        }
      }
    }

    expect(missingEntries).toEqual([]);
  });

  it('keeps server.json MCP Registry metadata in sync with package.json', () => {
    const PackageManifestSchema = z.object({
      name: z.string().min(1),
      version: z.string().min(1),
      mcpName: z.string().min(1),
    });
    const ServerManifestSchema = z.object({
      $schema: z.literal('https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json'),
      name: z.string().min(1),
      description: z.string().min(1).max(100),
      version: z.string().min(1),
      repository: z.object({
        url: z.literal('https://github.com/worklog-sh/worklog'),
        source: z.literal('github'),
      }),
      packages: z.array(
        z.object({
          registryType: z.string(),
          registryBaseUrl: z.string(),
          identifier: z.string(),
          version: z.string(),
          runtimeHint: z.string(),
          transport: z.object({ type: z.string() }),
          packageArguments: z.array(z.object({ type: z.string(), value: z.string().optional() })),
        }),
      ),
    });

    const pkg = PackageManifestSchema.parse(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')));
    const server = ServerManifestSchema.parse(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'server.json'), 'utf8')));

    expect(pkg.mcpName).toBe('io.github.worklog-sh/worklog');
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.packages).toHaveLength(1);
    expect(server.packages[0]).toMatchObject({
      registryType: 'npm',
      registryBaseUrl: 'https://registry.npmjs.org',
      identifier: pkg.name,
      version: pkg.version,
      runtimeHint: 'npx',
      transport: { type: 'stdio' },
      packageArguments: [{ type: 'positional', value: 'mcp' }],
    });
  });
});
