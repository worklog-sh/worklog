import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Checkpoint, Thread } from '../types.js';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const WORKER_PATH = path.join(REPO_ROOT, 'src', 'storage', '__tests__', 'fixtures', 'concurrent-worker.ts');

export const makeTempDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-sqlite-'));

export const removeDir = (directory: string): void => {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
};

export const openRaw = (dbPath: string, options: Database.Options = {}): Database.Database => {
  return new Database(dbPath, options);
};

export const thread = (id: string, overrides: Partial<Thread> = {}): Thread => ({
  id,
  project: 'worklog',
  title: `Thread ${id}`,
  status: 'active',
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
  ...overrides,
});

export const checkpoint = (
  id: string,
  threadId: string,
  overrides: Partial<Checkpoint> = {},
): Checkpoint => ({
  id,
  threadId,
  source: 'git',
  type: 'progress',
  summary: `Checkpoint ${id}`,
  createdAt: '2025-01-02T00:00:00.000Z',
  ...overrides,
});

export type WorkerResult = {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

/** Runs the TypeScript worker fixture in a separate Node.js process. */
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

/** Parses the last JSON line a worker printed. */
export const workerOutput = (result: WorkerResult): unknown => {
  const lines = result.stdout.trim().split('\n');
  const last = lines.at(-1) ?? '';
  try {
    return JSON.parse(last);
  } catch {
    throw new Error(`Worker output was not JSON (exit ${result.exitCode}): ${result.stdout}\n${result.stderr}`);
  }
};
