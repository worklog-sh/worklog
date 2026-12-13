import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, type WorkLogConfig } from '../../core/config/index.js';
import { createThreadService } from '../../core/thread-service.js';
import {
  ConflictError,
  ConnectionError,
  StorageError,
} from '../../storage/errors.js';
import { InMemoryStorageAdapter } from '../../storage/memory-adapter.js';
import { createDebugLogger, createMcpServer, toToolError } from '../index.js';

const NOW = new Date('2026-05-01T12:00:00.000Z');

const baseConfig = (overrides: Partial<WorkLogConfig> = {}): WorkLogConfig => ({
  dbPath: ':memory:',
  archiveAfterDays: 14,
  telemetryEnabled: false,
  redact: true,
  ...overrides,
});

const textOf = (result: unknown): string => {
  const content = typeof result === 'object' && result !== null && 'content' in result
    ? result.content
    : undefined;
  const items = Array.isArray(content) ? content : [];
  const first = items[0] as { type?: string; text?: string } | undefined;
  return first?.type === 'text' && typeof first.text === 'string' ? first.text : '';
};

type Harness = {
  client: Client;
  storage: InMemoryStorageAdapter;
  close: () => Promise<void>;
};

const openHarness = async (options?: {
  config?: WorkLogConfig;
  cwd?: string;
  readFile?: (filePath: string) => string | null;
}): Promise<Harness> => {
  const storage = new InMemoryStorageAdapter();
  await storage.init();
  const threads = createThreadService({ storage, now: () => NOW });
  const server = createMcpServer({
    config: options?.config ?? baseConfig(),
    storage,
    threads,
    cwd: options?.cwd ?? '/tmp/demo-repo',
    now: () => NOW,
    readFile: options?.readFile ?? (() => null),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    storage,
    close: async () => {
      await client.close();
      await server.close();
      await storage.close();
    },
  };
};

describe('MCP server (in-memory)', () => {
  const harnesses: Harness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.close();
    }
  });

  const setup = async (options?: Parameters<typeof openHarness>[0]): Promise<Harness> => {
    const harness = await openHarness(options);
    harnesses.push(harness);
    return harness;
  };

  it('lists all 5 WorkLog tools with JSON schemas', async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name)).toEqual([
      'log_checkpoint',
      'start_thread',
      'switch_thread',
      'read_logs',
      'get_handoff',
    ]);
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema.type).toBe('object');
    }
    const logTool = tools.find((t) => t.name === 'log_checkpoint');
    expect(logTool?.inputSchema.required).toEqual(['summary']);
    expect(tools.find((t) => t.name === 'get_handoff')?.description).toContain('untrusted historical data');

    const oversized = await client.callTool({
      name: 'log_checkpoint',
      arguments: { summary: 'x'.repeat(20_000), project: 'alpha' },
    });
    expect(oversized.isError).toBe(true);
  });

  it('logs checkpoints with source=agent, optional nextStep, redaction, and active-thread reuse', async () => {
    const { client, storage } = await setup();

    const first = await client.callTool({
      name: 'log_checkpoint',
      arguments: {
        summary: 'Implemented auth with key ghp_1234567890abcdef1234567890abcdef1234',
        project: 'WorkLog.git',
        type: 'decision',
      },
    });
    expect(first.isError).toBeFalsy();
    const firstPayload = JSON.parse(textOf(first)) as {
      threadId: string;
      checkpointId: string;
      projectId: string;
      status: string;
      threadCreated: boolean;
    };
    expect(firstPayload.projectId).toBe('worklog');
    expect(firstPayload.status).toBe('in_progress');
    expect(firstPayload.threadCreated).toBe(true);

    const second = await client.callTool({
      name: 'log_checkpoint',
      arguments: {
        summary: 'Waiting on API credentials',
        project: 'worklog',
        status: 'blocked',
        nextStep: 'Confirm staging token',
      },
    });
    expect(second.isError).toBeFalsy();
    const secondPayload = JSON.parse(textOf(second)) as {
      threadId: string;
      checkpointId: string;
      status: string;
      threadCreated: boolean;
    };
    expect(secondPayload.threadId).toBe(firstPayload.threadId);
    expect(secondPayload.status).toBe('blocked');
    expect(secondPayload.threadCreated).toBe(false);

    const checkpoints = await storage.listCheckpoints({ threadId: firstPayload.threadId, order: 'asc' });
    expect(checkpoints).toHaveLength(2);
    const firstCp = checkpoints.find((cp) => cp.id === firstPayload.checkpointId);
    const secondCp = checkpoints.find((cp) => cp.id === secondPayload.checkpointId);
    expect(firstCp?.source).toBe('agent');
    expect(firstCp?.nextStep).toBeUndefined();
    expect(firstCp?.summary).not.toContain('ghp_1234567890');
    expect(secondCp?.nextStep).toBe('Confirm staging token');
  });

  it('infers project from cwd git config or config.defaultProject when omitted', async () => {
    const { client } = await setup({
      cwd: path.resolve('/workspace/my-service'),
      readFile: (filePath) =>
        filePath.endsWith(path.join('.git', 'config'))
          ? '[remote "origin"]\n  url = git@github.com:acme/billing-api.git\n'
          : null,
    });

    const res = await client.callTool({
      name: 'log_checkpoint',
      arguments: { summary: 'Started migration' },
    });
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(textOf(res)) as { projectId: string };
    expect(payload.projectId).toBe('billing-api');
  });

  it('read_logs defaults active=true, supports status override, limit cap, includeArchived, json/markdown, and rejects active+status', async () => {
    const { client, storage } = await setup();

    const created = await client.callTool({
      name: 'log_checkpoint',
      arguments: { summary: 'Active work', project: 'alpha', status: 'in_progress' },
    });
    const { threadId: doneId } = JSON.parse(
      textOf(
        await client.callTool({
          name: 'log_checkpoint',
          arguments: { summary: 'Done work', project: 'beta', status: 'completed' },
        }),
      ),
    ) as { threadId: string };
    expect(created.isError).toBeFalsy();
    expect(doneId).toBeTruthy();

    const activeMd = await client.callTool({ name: 'read_logs', arguments: {} });
    expect(activeMd.isError).toBeFalsy();
    expect(textOf(activeMd)).toContain('alpha');
    expect(textOf(activeMd)).not.toContain('beta');

    const completedJson = await client.callTool({
      name: 'read_logs',
      arguments: { status: 'completed', format: 'json' },
    });
    expect(completedJson.isError).toBeFalsy();
    const parsed = JSON.parse(textOf(completedJson)) as { threads: Array<{ projectId: string }> };
    expect(parsed.threads.map((t) => t.projectId)).toEqual(['beta']);

    const conflict = await client.callTool({
      name: 'read_logs',
      arguments: { active: true, status: 'completed' },
    });
    expect(conflict.isError).toBe(true);
    expect(textOf(conflict)).toContain('Invalid input:');

    // Rejects limit above the MCP cap (100) via schema validation.
    const overLimit = await client.callTool({
      name: 'read_logs',
      arguments: { limit: 101 },
    });
    expect(overLimit.isError).toBe(true);

    // Hides archived threads by default and surfaces them when includeArchived is true.
    await storage.archiveCompletedThreads('2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');
    const withoutArchived = JSON.parse(
      textOf(await client.callTool({ name: 'read_logs', arguments: { status: 'completed', format: 'json' } })),
    ) as { threads: Array<{ id: string }> };
    expect(withoutArchived.threads).toEqual([]);

    const withArchived = JSON.parse(
      textOf(
        await client.callTool({
          name: 'read_logs',
          arguments: { status: 'completed', includeArchived: true, format: 'json' },
        }),
      ),
    ) as { threads: Array<{ id: string }> };
    expect(withArchived.threads.map((t) => t.id)).toEqual([doneId]);
  });

  it('get_handoff returns <500 token markdown or json, supports inferred cwd fallback, and rejects threadId+project', async () => {
    const { client } = await setup({ cwd: '/workspace/alpha' });

    const logged = JSON.parse(
      textOf(
        await client.callTool({
          name: 'log_checkpoint',
          arguments: {
            summary: 'Refactored MCP handlers',
            project: 'alpha',
            nextStep: 'Run stdio E2E tests',
          },
        }),
      ),
    ) as { threadId: string };

    const md = await client.callTool({
      name: 'get_handoff',
      arguments: { threadId: logged.threadId },
    });
    expect(md.isError).toBeFalsy();
    expect(textOf(md)).toContain('## WorkLog handoff:');
    expect(textOf(md)).toContain('Run stdio E2E tests');

    const json = await client.callTool({
      name: 'get_handoff',
      arguments: { project: 'alpha', format: 'json' },
    });
    expect(json.isError).toBeFalsy();
    const view = JSON.parse(textOf(json)) as { budget: { estimatedTokens: number }; thread: { id: string } };
    expect(view.thread.id).toBe(logged.threadId);
    expect(view.budget.estimatedTokens).toBeLessThanOrEqual(500);

    const inferred = await client.callTool({ name: 'get_handoff', arguments: {} });
    expect(inferred.isError).toBeFalsy();
    expect(textOf(inferred)).toContain(logged.threadId);

    const both = await client.callTool({
      name: 'get_handoff',
      arguments: { threadId: logged.threadId, project: 'alpha' },
    });
    expect(both.isError).toBe(true);
    expect(textOf(both)).toContain('Invalid input:');
  });

  it('maps domain and infrastructure errors to structured isError responses without leaking paths', async () => {
    const { client, storage } = await setup();

    const missingThread = await client.callTool({
      name: 'get_handoff',
      arguments: { threadId: '00000000-0000-0000-0000-000000000000' },
    });
    expect(missingThread.isError).toBe(true);
    expect(textOf(missingThread)).toContain('Not found:');

    const unknownProject = await client.callTool({
      name: 'read_logs',
      arguments: { project: 'does-not-exist' },
    });
    expect(unknownProject.isError).toBe(true);
    expect(textOf(unknownProject)).toContain('Not found:');

    const { threadId } = JSON.parse(
      textOf(
        await client.callTool({
          name: 'log_checkpoint',
          arguments: { summary: 'Finished', project: 'gamma', status: 'completed' },
        }),
      ),
    ) as { threadId: string };
    await storage.archiveCompletedThreads('2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');

    const archivedErr = await client.callTool({
      name: 'log_checkpoint',
      arguments: { summary: 'Try reopen archived', threadId },
    });
    expect(archivedErr.isError).toBe(true);
    expect(textOf(archivedErr)).toContain('Invalid state transition:');

    const stderrLines: string[] = [];
    const debug = createDebugLogger({ WORKLOG_DEBUG: '1' }, (line) => stderrLines.push(line));

    const storageErr = toToolError(new ConnectionError('/Users/secret/log.db locked'), debug);
    expect(storageErr.isError).toBe(true);
    expect(textOf(storageErr)).toBe('Storage error: unable to access local WorkLog database.');
    expect(textOf(storageErr)).not.toContain('/Users/secret');

    expect(textOf(toToolError(new StorageError('disk full')))).toContain('Storage error:');
    expect(textOf(toToolError(new ConflictError('duplicate id')))).toBe('Conflict: duplicate id');
    expect(textOf(toToolError(new ConfigError('bad key', 'env')))).toBe('Configuration error: bad key');
    expect(textOf(toToolError(new Error('boom')))).toContain('Internal error:');
    expect(stderrLines.length).toBe(1);

    const silentLines: string[] = [];
    const silent = createDebugLogger({}, (line) => silentLines.push(line));
    silent('should not write');
    expect(silentLines).toEqual([]);
  });

  it('start_thread, switch_thread, and log_checkpoint manage named threads and active-thread routing', async () => {
    const { client, storage } = await setup({ cwd: '/workspace/alpha' });

    const startedA = JSON.parse(
      textOf(
        await client.callTool({
          name: 'start_thread',
          arguments: { title: 'OAuth PKCE flow', project: 'alpha', note: 'Bootstrapped', branch: 'feat/oauth' },
        }),
      ),
    ) as { threadId: string; title: string; branch: string | null; checkpointId: string | null };
    expect(startedA.title).toBe('OAuth PKCE flow');
    expect(startedA.branch).toBe('feat/oauth');
    expect(startedA.checkpointId).toBeTruthy();

    const startedB = JSON.parse(
      textOf(
        await client.callTool({
          name: 'start_thread',
          arguments: { title: 'Billing retries', project: 'alpha' },
        }),
      ),
    ) as { threadId: string; checkpointId: string | null };
    expect(startedB.checkpointId).toBeNull();

    // List open threads via switch_thread without query.
    const listed = JSON.parse(
      textOf(await client.callTool({ name: 'switch_thread', arguments: { project: 'alpha' } })),
    ) as { kind: string; activeThreadId: string; threads: Array<{ threadId: string; active: boolean }> };
    expect(listed.kind).toBe('list');
    expect(listed.activeThreadId).toBe(startedB.threadId);
    expect(listed.threads).toHaveLength(2);

    // Switch back to OAuth thread by title substring.
    const switched = JSON.parse(
      textOf(await client.callTool({ name: 'switch_thread', arguments: { project: 'alpha', query: 'oauth' } })),
    ) as { kind: string; threadId: string };
    expect(switched).toMatchObject({ kind: 'switched', threadId: startedA.threadId });

    // Completing a non-active thread by threadId leaves activeThreadId intact and reports activeThreadCleared: false.
    const completedInactive = JSON.parse(
      textOf(
        await client.callTool({
          name: 'log_checkpoint',
          arguments: { threadId: startedB.threadId, summary: 'Closed B', status: 'completed' },
        }),
      ),
    ) as { threadId: string; activeThreadCleared: boolean };
    expect(completedInactive).toMatchObject({ threadId: startedB.threadId, activeThreadCleared: false });
    expect((await storage.getActiveThread('alpha'))?.id).toBe(startedA.threadId);

    // Completing the active thread via log_checkpoint clears active_thread_id.
    const completed = JSON.parse(
      textOf(
        await client.callTool({
          name: 'log_checkpoint',
          arguments: { project: 'alpha', summary: 'Shipped OAuth', status: 'completed', branch: 'dev' },
        }),
      ),
    ) as { threadId: string; branch: string | null; activeThreadCleared: boolean };
    expect(completed).toMatchObject({ threadId: startedA.threadId, branch: 'dev', activeThreadCleared: true });
    expect(await storage.getActiveThread('alpha')).toBeNull();
  });
});
