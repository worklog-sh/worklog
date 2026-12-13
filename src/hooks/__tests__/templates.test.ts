import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SKILL_TEMPLATE_PATH = path.join(REPO_ROOT, 'templates', 'skills', 'SKILL.md');
const POST_COMMIT_TEMPLATE_PATH = path.join(REPO_ROOT, 'templates', 'hooks', 'post-commit');
const POST_MERGE_TEMPLATE_PATH = path.join(REPO_ROOT, 'templates', 'hooks', 'post-merge');
const PACKAGE_JSON_PATH = path.join(REPO_ROOT, 'package.json');

const SECRET_OR_URL_RE = /https?:\/\/|\b(gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_]{10,}/;
const LOCAL_PATH_RE = /\/Users\/|\/home\/|[A-Za-z]:\\/;

describe('templates', () => {
  it('keeps SKILL.md strictly under 150 lines with required CLI playbook commands', () => {
    const content = fs.readFileSync(SKILL_TEMPLATE_PATH, 'utf8');
    const lines = content.trimEnd().split('\n');

    expect(lines.length).toBeGreaterThan(20);
    expect(lines.length).toBeLessThan(150);

    expect(content).toContain('get_handoff');
    expect(content).toContain('read_logs');
    expect(content).toContain('start_thread');
    expect(content).toContain('switch_thread');
    expect(content).toContain('log_checkpoint');
    expect(content).toContain('worklog handoff');
    expect(content).toContain('worklog read --active --jsonl');
    expect(content).toContain('wl start');
    expect(content).toContain('wl use');
    expect(content).toContain('wl done');
    expect(content).toContain('worklog add');
    expect(content).toContain('git checkout');
  });

  it('contains no hardcoded URLs, tokens, secrets, or local paths in templates', () => {
    const files = [SKILL_TEMPLATE_PATH, POST_COMMIT_TEMPLATE_PATH, POST_MERGE_TEMPLATE_PATH];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect(SECRET_OR_URL_RE.test(content)).toBe(false);
      expect(LOCAL_PATH_RE.test(content)).toBe(false);
    }
  });

  it('packages templates/ alongside dist/ in package.json files', () => {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8')) as { files?: unknown };
    expect(Array.isArray(pkg.files)).toBe(true);
    expect(pkg.files).toContain('dist');
    expect(pkg.files).toContain('templates');
    expect(fs.existsSync(POST_COMMIT_TEMPLATE_PATH)).toBe(true);
    expect(fs.existsSync(POST_MERGE_TEMPLATE_PATH)).toBe(true);
    expect(fs.existsSync(SKILL_TEMPLATE_PATH)).toBe(true);
  });
});
