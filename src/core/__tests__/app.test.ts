import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openApp } from '../app.js';
import type { WorkLogConfig } from '../config/index.js';
import { buildDailyView, buildHandoffView, buildReadView, buildStatusView } from '../views/index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const tempDirs: string[] = [];

const makeConfig = (archiveAfterDays = 14): WorkLogConfig => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-app-'));
  tempDirs.push(dir);
  return {
    dbPath: path.join(dir, 'log.db'),
    archiveAfterDays,
    telemetryEnabled: false,
    redact: true,
  };
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('openApp auto-archiving', () => {
  it('archives completed threads older than threshold + 1h, keeps threshold - 1h and open threads, and excludes archived from views', async () => {
    const config = makeConfig(14);
    const now = new Date('2026-12-20T12:00:00.000Z');
    const thresholdMs = 14 * DAY_MS;

    const setup = await openApp(config, { now: () => now });
    try {
      const openThread = await setup.threads.startThread({
        source: 'manual',
        project: 'worklog',
        title: 'Open thread',
        branch: 'feat/open',
        note: 'Still open after 30d',
        createdAt: new Date(now.getTime() - 30 * DAY_MS).toISOString(),
      });
      const blockedThread = await setup.threads.startThread({
        source: 'manual',
        project: 'worklog',
        title: 'Blocked thread',
        branch: 'feat/blocked',
        createdAt: new Date(now.getTime() - 29 * DAY_MS).toISOString(),
      });
      await setup.threads.record({
        source: 'manual',
        threadId: blockedThread.thread.id,
        branch: 'feat/blocked',
        status: 'blocked',
        summary: 'Still blocked after 30d',
        createdAt: new Date(now.getTime() - 29 * DAY_MS).toISOString(),
        id: 'cp-old-blocked',
      });
      const staleDone = await setup.threads.startThread({
        source: 'manual',
        project: 'worklog',
        title: 'Stale done thread',
        branch: 'feat/stale-done',
        createdAt: new Date(now.getTime() - thresholdMs - HOUR_MS).toISOString(),
      });
      await setup.threads.record({
        source: 'manual',
        threadId: staleDone.thread.id,
        branch: 'feat/stale-done',
        status: 'completed',
        summary: 'Completed 14d + 1h ago',
        createdAt: new Date(now.getTime() - thresholdMs - HOUR_MS).toISOString(),
        id: 'cp-stale-done',
      });
      const freshDone = await setup.threads.startThread({
        source: 'manual',
        project: 'worklog',
        title: 'Fresh done thread',
        branch: 'feat/fresh-done',
        createdAt: new Date(now.getTime() - thresholdMs + HOUR_MS).toISOString(),
      });
      await setup.threads.record({
        source: 'manual',
        threadId: freshDone.thread.id,
        branch: 'feat/fresh-done',
        status: 'completed',
        summary: 'Completed 14d - 1h ago',
        createdAt: new Date(now.getTime() - thresholdMs + HOUR_MS).toISOString(),
        id: 'cp-fresh-done',
      });
      void openThread;
    } finally {
      await setup.close();
    }

    // Re-opening runs the deterministic auto-archive sweep.
    const app = await openApp(config, { now: () => now });
    try {
      const active = await buildReadView(app.storage, {}, now);
      expect(active.threads.map((thread) => thread.summary)).toEqual([
        'Completed 14d - 1h ago',
        'Still blocked after 30d',
        'Still open after 30d',
      ]);

      const all = await buildReadView(app.storage, { includeArchived: true }, now);
      const archived = all.threads.find((thread) => thread.summary === 'Completed 14d + 1h ago');
      expect(archived?.archived).toBe(true);
      const storedArchived = await app.storage.getThreadById(archived?.id ?? '');
      expect(storedArchived?.archivedAt).toBe(now.toISOString());

      const status = await buildStatusView(app.storage, {}, now);
      expect(status.projects.flatMap((project) => project.threads).map((thread) => thread.summary)).toEqual([
        'Still blocked after 30d',
        'Still open after 30d',
      ]);

      const daily = await buildDailyView(app.storage, {}, now);
      expect(daily.blocked.map((thread) => thread.summary)).toEqual(['Still blocked after 30d']);
      expect(daily.completed).toEqual([]);
      expect(daily.inProgress).toEqual([]);

      const handoff = await buildHandoffView(app.storage, { project: 'worklog' }, {}, now);
      expect(handoff.thread?.summary).toBe('Still blocked after 30d');

      // Underlying checkpoint history is never deleted.
      const checkpoints = await app.storage.listCheckpoints({ threadId: archived?.id ?? '' });
      expect(checkpoints.map((cp) => cp.id)).toEqual(['cp-stale-done']);

      // Re-running sweep is idempotent.
      const secondSweep = await app.storage.archiveCompletedThreads(
        new Date(now.getTime() - thresholdMs).toISOString(),
        now.toISOString(),
      );
      expect(secondSweep).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('persists redacted checkpoints and null nextStep in SQLite via openApp', async () => {
    const config = makeConfig(14);
    const app = await openApp(config, { now: () => new Date('2026-12-20T12:00:00.000Z') });
    try {
      const redacted = await app.threads.record({
        source: 'manual',
        project: 'worklog',
        summary: 'Debugged host 10.0.0.8',
        nextStep: '   ',
      });
      expect(redacted.redactedRules).toEqual(['PRIVATE_IPV4']);
      const stored = await app.storage.getCheckpointById(redacted.checkpoint.id);
      expect(stored?.summary).toBe('Debugged host [REDACTED:PRIVATE_IP]');
      expect(stored?.nextStep).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
