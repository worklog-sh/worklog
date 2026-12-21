import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SKILL_TEMPLATE_PATH = path.join(REPO_ROOT, 'templates', 'skills', 'SKILL.md');
const HOOKS_TEMPLATES_DIR = path.join(REPO_ROOT, 'templates', 'hooks');
const PACKAGE_JSON_PATH = path.join(REPO_ROOT, 'package.json');

const SECRET_OR_URL_RE = /https?:\/\/|\b(gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_]{10,}/;
const LOCAL_PATH_RE = /\/Users\/|\/home\/|[A-Za-z]:\\/;

describe('templates', () => {
  it('removes templates/hooks/ completely', () => {
    expect(fs.existsSync(HOOKS_TEMPLATES_DIR)).toBe(false);
  });

  it('keeps SKILL.md strictly under 150 lines with explicit threadId, completion, and zero passive-hook claims', () => {
    const content = fs.readFileSync(SKILL_TEMPLATE_PATH, 'utf8');
    const lines = content.trimEnd().split('\n');

    expect(lines.length).toBeGreaterThan(20);
    expect(lines.length).toBeLessThan(150);

    expect(content).toContain('get_handoff');
    expect(content).toContain('read_logs');
    expect(content).toContain('start_thread');
    expect(content).toContain('switch_thread');
    expect(content).toContain('log_checkpoint');
    expect(content).toContain('threadId');
    expect(content).toContain('--thread');
    expect(content).toContain('status: "completed"');
    expect(content).toContain('worklog handoff');
    expect(content).toContain('worklog read --active --jsonl');
    expect(content).toContain('wl start');
    expect(content).toContain('wl use');
    expect(content).toContain('wl done');
    expect(content).toContain('worklog add');
    expect(content).toContain('git checkout');
    expect(content).toContain('--json');
    expect(content).toContain('--jsonl');
    expect(content).toContain('NO_COLOR=1');

    // Must not claim passive Git hooks capture commits or merges.
    expect(content).not.toMatch(/post-commit|post-merge|post-checkout|Git hooks/i);
  });

  it('defines thread lifecycle rules (stay vs. start new) and blocked-checkpoint rules for disproven plans', () => {
    const content = fs.readFileSync(SKILL_TEMPLATE_PATH, 'utf8');

    // Stay on the same thread for branch hops, CI fixes, retries, and replacement PRs.
    expect(content).toMatch(/CI fixes,\s*retries,\s*or replacement PRs/i);
    // Start a new thread for unrelated work or follow-up/hotfix after completion.
    expect(content).toMatch(/unrelated deliverable\/task/i);
    expect(content).toMatch(/follow-up or hotfix after[^\n]*completed/i);
    expect(content).toMatch(/as soon as the task or PR is done/i);
    // Log a blocked checkpoint before asking the user after a disproven/abandoned plan or user-decision blocker.
    expect(content).toMatch(/disproven,\s*abandoned,\s*or requires a user decision/i);
    expect(content).toContain('status: "blocked"');
    expect(content).toContain('--status blocked');
    expect(content).toMatch(/before\** asking the user/i);
    expect(content).toMatch(/what failed[^\n]*summary[^\n]*open question[^\n]*next_step/i);
    expect(content).toMatch(/minor implementation details/i);
  });

  it('contains no hardcoded URLs, tokens, secrets, or local paths in SKILL.md', () => {
    const content = fs.readFileSync(SKILL_TEMPLATE_PATH, 'utf8');
    expect(SECRET_OR_URL_RE.test(content)).toBe(false);
    expect(LOCAL_PATH_RE.test(content)).toBe(false);
  });

  it('packages templates/ alongside dist/ in package.json files', () => {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8')) as { files?: unknown };
    expect(Array.isArray(pkg.files)).toBe(true);
    expect(pkg.files).toContain('dist');
    expect(pkg.files).toContain('templates');
    expect(fs.existsSync(SKILL_TEMPLATE_PATH)).toBe(true);
    expect(fs.existsSync(HOOKS_TEMPLATES_DIR)).toBe(false);
  });
});
