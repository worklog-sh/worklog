import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createThreadService } from '../../core/index.js';
import { InMemoryStorageAdapter } from '../../storage/memory-adapter.js';
import { createHarness, TEST_CONFIG } from './harness.js';

describe('task-switching CLI commands (WL-33)', () => {
  it('supports start, parallel threads, use, done, and branch-hopping without splitting', async () => {
    const { run, storage } = createHarness();

    const startA = await run(['start', 'OAuth PKCE flow', '-p', 'alpha', '--note', 'Created client', '--next', 'Wire callback', '--branch', 'feat/oauth']);
    expect(startA.code).toBe(0);
    expect(startA.stdout).toMatch(/^\[alpha\] Started thread id-1: OAuth PKCE flow$/);

    // Hop branches on the same task — must NOT split the thread.
    const hop1 = await run(['Resolved merge conflict', '-p', 'alpha', '--branch', 'pre-prod']);
    const hop2 = await run(['Back on dev branch', '-p', 'alpha', '--branch', 'dev']);
    expect(hop1.code).toBe(0);
    expect(hop2.code).toBe(0);

    const checkpointsA = await storage.listCheckpoints({ threadId: 'id-1', order: 'asc' });
    expect(checkpointsA.map((c) => c.branch)).toEqual(['feat/oauth', 'pre-prod', 'dev']);

    // Start a second parallel thread in the same project.
    const startB = await run(['start', 'Billing webhook retries', '-p', 'alpha']);
    expect(startB.code).toBe(0);
    expect(startB.stdout).toContain('Billing webhook retries');

    const logB = await run(['Added exponential backoff', '-p', 'alpha', '--branch', 'feat/billing']);
    expect(logB.code).toBe(0);

    // `wl use` without query lists both open threads with `*` on active.
    const listed = await run(['use', '-p', 'alpha']);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toMatch(/^\* id-\d+ \[in_progress\] Billing webhook retries/m);
    expect(listed.stdout).toContain('  id-1 [in_progress] OAuth PKCE flow');

    // Switch back to Task A by ID prefix, then verify routing.
    const switchedById = await run(['use', 'id-1', '-p', 'alpha']);
    expect(switchedById.code).toBe(0);
    expect(switchedById.stdout).toBe('[alpha] Active thread -> id-1: OAuth PKCE flow');

    // Subsequent default write routes to Task A.
    const resumed = await run(['Added PKCE verifier', '-p', 'alpha']);
    expect(resumed.code).toBe(0);
    expect((await storage.listCheckpoints({ threadId: 'id-1' })).length).toBe(4);

    // Complete Task A, clearing active pointer and latestNextStep.
    const done = await run(['done', 'Shipped OAuth', '-p', 'alpha', '--branch', 'feat/oauth']);
    expect(done.code).toBe(0);
    expect(done.stdout).toBe('[alpha] Completed thread id-1: OAuth PKCE flow');
    expect(await storage.getActiveThread('alpha')).toBeNull();
    const completedThread = await storage.getThreadById('id-1');
    expect(completedThread?.status).toBe('completed');
    expect(completedThread?.latestNextStep).toBeUndefined();

    // Calling `wl done` with no active thread exits 1 cleanly.
    const doneAgain = await run(['done', '-p', 'alpha']);
    expect(doneAgain.code).toBe(1);
    expect(doneAgain.stderr).toContain('No active thread');
  });

  it('exits with code 2 on ambiguous or unmatched wl use queries and lists candidates', async () => {
    const { run } = createHarness();
    await run(['start', 'Fix auth login', '-p', 'alpha']);
    await run(['start', 'Fix auth logout', '-p', 'alpha']);

    const ambiguous = await run(['use', 'auth', '-p', 'alpha']);
    expect(ambiguous.code).toBe(2);
    expect(ambiguous.stderr).toContain('Multiple open threads match');
    expect(ambiguous.stderr).toContain('Fix auth login');
    expect(ambiguous.stderr).toContain('Fix auth logout');

    const missing = await run(['use', 'nonexistent', '-p', 'alpha']);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('No open thread matched');
  });

  it('exposes --source and --branch hook contract on worklog add', async () => {
    const { run, storage } = createHarness();
    await run(['start', 'Hook target task', '-p', 'alpha']);

    const hooked = await run(['add', 'Committed migration', '-p', 'alpha', '--source', 'git', '--branch', 'feat/hooks']);
    expect(hooked.code).toBe(0);

    const checkpoints = await storage.listCheckpoints({ projectId: 'alpha' });
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toMatchObject({
      source: 'git',
      branch: 'feat/hooks',
      summary: 'Committed migration',
    });
  });

  it('persists explicit --branch on wl start without --note and does not leak cwd branch onto --project', async () => {
    const { run, storage } = createHarness();
    const started = await run(['start', 'Branch-only start', '-p', 'alpha', '--branch', 'feat/branch-only']);
    expect(started.code).toBe(0);
    expect((await storage.getActiveThread('alpha'))?.latestBranch).toBe('feat/branch-only');

    // Running with explicit -p other-proj from this git repo must not stamp this repo's branch onto other-proj.
    const external = await run(['External note', '-p', 'other-proj']);
    expect(external.code).toBe(0);
    const otherCheckpoints = await storage.listCheckpoints({ projectId: 'other-proj' });
    expect(otherCheckpoints[0]?.branch).toBeUndefined();
  });

  it('supports wl done --thread <id> without disturbing another active thread and rejects --thread + --project', async () => {
    const { run, storage } = createHarness();
    await run(['start', 'Task A', '-p', 'alpha']);
    await run(['start', 'Task B', '-p', 'alpha']);

    const conflict = await run(['done', '--thread', 'id-1', '-p', 'alpha']);
    expect(conflict.code).toBe(2);

    const missing = await run(['done', '--thread', 'does-not-exist']);
    expect(missing.code).toBe(1);

    const doneA = await run(['done', 'Merged Task A', '--thread', 'id-1', '--branch', 'main']);
    expect(doneA.code).toBe(0);
    expect(doneA.stdout).toBe('[alpha] Completed thread id-1: Task A');
    expect((await storage.getThreadById('id-1'))?.status).toBe('completed');
    expect((await storage.getActiveThread('alpha'))?.id).toBe('id-2');
  });

  it('prints the full UUID on wl start so wl add --thread and wl done --thread work verbatim', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.init();
    const threads = createThreadService({ storage, newId: randomUUID });
    const { run } = createHarness();
    const services = {
      loadConfig: () => TEST_CONFIG,
      openApp: async () => ({ config: TEST_CONFIG, storage, threads, close: async () => {} }),
    };

    const started = await run(['start', 'Full UUID task', '-p', 'alpha'], { services });
    expect(started.code).toBe(0);
    const match = /^\[alpha\] Started thread ([0-9a-f-]{36}): Full UUID task$/.exec(started.stdout);
    expect(match?.[1]).toBeTruthy();
    const fullId = match![1]!;

    const added = await run(['add', 'Logged with full UUID', '--thread', fullId], { services });
    expect(added.code).toBe(0);

    const finished = await run(['done', 'Merged full UUID task', '--thread', fullId], { services });
    expect(finished.code).toBe(0);
    expect((await storage.getThreadById(fullId))?.status).toBe('completed');
  });
});
