import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { StorageAdapter } from '../adapter.js';
import type { NewThread, RecordCheckpointCommand, Thread } from '../types.js';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const WORKER_PATH = path.join(REPO_ROOT, 'src', 'storage', '__tests__', 'fixtures', 'concurrent-worker.ts');

export const makeTempDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-sqlite-'));

export const removeDir = (directory: string): void => {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
};

export const openRaw = (dbPath: string, options: Database.Options = {}): Database.Database => {
  return new Database(dbPath, options);
};

export const T0 = '2025-01-01T00:00:00.000Z';

export const newThread = (id: string, overrides: Partial<NewThread> = {}): NewThread => ({
  id,
  projectId: 'worklog',
  title: `Thread ${id}`,
  createdAt: T0,
  ...overrides,
});

/** Ensures the project exists, then creates the thread. */
export const seedThread = async (
  storage: Pick<StorageAdapter, 'ensureProject' | 'createThread'>,
  id: string,
  overrides: Partial<NewThread> = {},
): Promise<Thread> => {
  const thread = newThread(id, overrides);
  await storage.ensureProject({ key: thread.projectId, displayName: thread.projectId }, T0);
  return storage.createThread(thread);
};

/** A command appending to an existing thread. */
export const checkpointCommand = (
  id: string,
  threadId: string,
  overrides: Partial<RecordCheckpointCommand['checkpoint']> = {},
): RecordCheckpointCommand => ({
  checkpoint: {
    id,
    source: 'git',
    type: 'progress',
    summary: `Checkpoint ${id}`,
    createdAt: '2025-01-02T00:00:00.000Z',
    ...overrides,
  },
  target: { kind: 'thread', threadId },
});

export type WorkerResult = {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

export const runWorker = (args: readonly string[]): Promise<WorkerResult> => {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', WORKER_PATH, ...args], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
};

export const workerOutput = (result: WorkerResult): unknown => {
  const lines = result.stdout.trim().split('\n');
  const last = lines.at(-1) ?? '';
  try {
    return JSON.parse(last);
  } catch {
    throw new Error(`Worker output was not JSON (exit ${result.exitCode}): ${result.stdout}\n${result.stderr}`);
  }
};

export const p95 = (samples: readonly number[]): number => {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
};

export const numberArrayField = (value: unknown, key: string): number[] => {
  if (typeof value !== 'object' || value === null || !(key in value)) {
    throw new Error(`Worker output has no ${key} field.`);
  }
  const field: unknown = Reflect.get(value, key);
  if (!Array.isArray(field) || !field.every((item) => typeof item === 'number')) {
    throw new Error(`Worker output field ${key} is not a number array.`);
  }
  return field.filter((item): item is number => typeof item === 'number');
};

export const numberField = (value: unknown, key: string): number => {
  const field: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
  if (typeof field !== 'number') {
    throw new Error(`Worker output field ${key} is not a number.`);
  }
  return field;
};
