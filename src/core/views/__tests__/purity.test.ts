import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDailyView } from '../daily-view.js';
import { buildHandoffView } from '../handoff-view.js';
import { buildReadView } from '../read-view.js';
import { buildRecapView } from '../recap.js';
import { buildStatusView } from '../status-view.js';
import { createStorage, hoursAgo, NOW, seed } from './fixtures.js';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const VIEW_DIRS = [path.join(SRC_ROOT, 'core', 'views'), path.join(SRC_ROOT, 'cli', 'commands')].filter((dir) => fs.existsSync(dir));
const FORBIDDEN_IMPORT = /\bfrom\s+['"](node:)?(http|https|http2|net|tls|dgram|child_process)['"]|['"](better-sqlite3|node:sqlite|sqlite3|openai|@anthropic-ai\/[^'"]+|@google\/generative-ai|ai)['"]|\bfetch\s*\(/;

const productionSources = (directory: string): string[] => {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : productionSources(fullPath);
    }
    return entry.name.endsWith('.ts') ? [fullPath] : [];
  });
};

describe('view purity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never imports network, process, SQLite, or LLM modules', () => {
    const offenders = VIEW_DIRS.flatMap(productionSources)
      .filter((file) => FORBIDDEN_IMPORT.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_ROOT, file));
    expect(offenders).toEqual([]);
  });

  it('builds every view without calling fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const storage = await createStorage();
    await seed(storage, { thread: 't1', at: hoursAgo(1) });
    await buildReadView(storage, {}, NOW);
    await buildStatusView(storage, {}, NOW);
    await buildDailyView(storage, {}, NOW);
    await buildHandoffView(storage, { inferredProject: null }, {}, NOW);
    await buildRecapView(storage, {}, NOW);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
