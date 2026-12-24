import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { McpUpdateNotifier } from '../../core/updates/index.js';
import { ConfigError, type WorkLogConfig } from '../../core/config/index.js';
import { createThreadService } from '../../core/thread-service.js';
import {
  ConflictError,
  ConnectionError,
  StorageError,
} from '../../storage/errors.js';
import { InMemoryStorageAdapter } from '../../storage/memory-adapter.js';
import {
  MISSING_THREAD_ID_MESSAGE,
  createDebugLogger,
  createMcpServer,
  toToolError,
  type McpTelemetryReporter,
} from '../index.js';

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
  updateNotifier?: McpUpdateNotifier;
  reportTelemetry?: McpTelemetryReporter;
  clientName?: string;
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
    ...(options?.updateNotifier === undefined ? {} : { updateNotifier: options.updateNotifier }),
    ...(options?.reportTelemetry === undefined ? {} : { reportTelemetry: options.reportTelemetry }),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: options?.clientName ?? 'test-client', version: '1.0.0' });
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

  const startThread = async (
    client: Client,
    args: {
      title: string;
      project?: string;
      note?: string;
      nextStep?: string;
      branch?: string;
      setActive?: boolean;
    },
  ): Promise<{
    threadId: string;
    projectId: string;
    title: string;
    status: string;
    active: boolean;
    checkpointId: string | null;
    branch: string | null;
  }> => {
    const res = await client.callTool({ name: 'start_thread', arguments: args });
    expect(res.isError).toBeFalsy();
    return JSON.parse(textOf(res));
  };

  it('reports the normalized agent after the handshake and each tool at most once per session', async () => {
    const events: Array<[string, unknown]> = [];
    const { client } = await setup({
      clientName: 'claude-code',
      reportTelemetry: (command, extras) => {
        events.push([command, extras]);
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual([['mcp', { agent: 'claude-code' }]]);

    const started = await startThread(client, { title: 'Telemetry cap', project: 'alpha' });
    await client.callTool({ name: 'read_logs', arguments: {} });
    await client.callTool({ name: 'read_logs', arguments: { status: 'completed' } });
    await client.callTool({ name: 'log_checkpoint', arguments: { threadId: started.threadId, summary: 'one' } });
    await client.callTool({ name: 'log_checkpoint', arguments: { threadId: started.threadId, summary: 'two' } });

    expect(events).toEqual([
      ['mcp', { agent: 'claude-code' }],
      ['mcp_tool', { tool: 'start_thread', agent: 'claude-code' }],
      ['mcp_tool', { tool: 'read_logs', agent: 'claude-code' }],
      ['mcp_tool', { tool: 'log_checkpoint', agent: 'claude-code' }],
    ]);
    expect(JSON.stringify(events)).not.toContain('Telemetry cap');
  });

  it('keeps serving tools when the telemetry reporter throws', async () => {
    const { client } = await setup({
      clientName: 'acme-agent',
      reportTelemetry: () => {
        throw new Error('telemetry failure');
      },
    });
    const res = await client.callTool({ name: 'read_logs', arguments: {} });
    expect(res.isError).toBeFalsy();
  });

  it('lists all 5 WorkLog tools with JSON schemas requiring threadId on log_checkpoint', async () => {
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
    expect(logTool?.inputSchema.required).toEqual(['threadId', 'summary']);
    expect(logTool?.description).toContain('threadId');
    expect(logTool?.description).toContain('completed');
    expect(tools.find((t) => t.name === 'start_thread')?.description).toContain('threadId');
    expect(tools.find((t) => t.name === 'get_handoff')?.description).toContain('untrusted historical data');

    const started = await startThread(client, { title: 'Schema validation test', project: 'alpha' });
    const oversized = await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: started.threadId, summary: 'x'.repeat(20_000), project: 'alpha' },
    });
    expect(oversized.isError).toBe(true);
  });

  it('rejects missing, empty, whitespace-only, unknown, and project-mismatched threadId without writing', async () => {
    const { client, storage } = await setup();
    const threadA = await startThread(client, { title: 'Task A', project: 'project-a' });
    expect((await storage.getActiveThread('project-a'))?.id).toBe(threadA.threadId);

    // Omitting threadId
    const missing = await client.callTool({
      name: 'log_checkpoint',
      arguments: { summary: 'Should fail without threadId', project: 'project-a' },
    });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain(MISSING_THREAD_ID_MESSAGE);

    // Empty string threadId
    const empty = await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: '', summary: 'Should fail with empty threadId' },
    });
    expect(empty.isError).toBe(true);
    expect(textOf(empty)).toContain(MISSING_THREAD_ID_MESSAGE);

    // Whitespace-only threadId
    const whitespace = await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: '   ', summary: 'Should fail with whitespace threadId' },
    });
    expect(whitespace.isError).toBe(true);
    expect(textOf(whitespace)).toContain(MISSING_THREAD_ID_MESSAGE);

    // Unknown threadId: returns isError, creates no thread, leaves active_thread_id untouched.
    const unknown = await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: '00000000-0000-0000-0000-000000000000', summary: 'Unknown thread write' },
    });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('Not found:');
    expect(await storage.listThreads({})).toHaveLength(1);
    expect((await storage.getActiveThread('project-a'))?.id).toBe(threadA.threadId);

    // Project mismatch: threadId belongs to project-a, caller passes project-b.
    const mismatch = await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: threadA.threadId, project: 'project-b', summary: 'Wrong project' },
    });
    expect(mismatch.isError).toBe(true);
    expect(textOf(mismatch)).toContain('Project mismatch');

    // Zero checkpoints were written by any of the rejected calls.
    expect(await storage.listCheckpoints({})).toEqual([]);
  });

  it('prevents cross-thread contamination in concurrent sessions and supports setActive: false', async () => {
    const { client, storage } = await setup();

    const threadA = await startThread(client, { title: 'Session A: OAuth flow', project: 'repo' });
    const threadB = await startThread(client, { title: 'Session B: Billing retries', project: 'repo' });
    expect((await storage.getActiveThread('repo'))?.id).toBe(threadB.threadId);

    // Session A logs with its explicit threadId even though active_thread_id moved to B.
    const logA = await client.callTool({
      name: 'log_checkpoint',
      arguments: {
        threadId: threadA.threadId,
        summary: 'Implemented PKCE verifier',
        nextStep: 'Wire callback route',
      },
    });
    expect(logA.isError).toBeFalsy();
    const payloadA = JSON.parse(textOf(logA)) as { threadId: string; status: string };
    expect(payloadA.threadId).toBe(threadA.threadId);
    expect(payloadA.status).toBe('in_progress');

    expect(await storage.listCheckpoints({ threadId: threadA.threadId })).toHaveLength(1);
    expect(await storage.listCheckpoints({ threadId: threadB.threadId })).toHaveLength(0);
    expect((await storage.getActiveThread('repo'))?.id).toBe(threadB.threadId);

    // start_thread with setActive: false creates Thread C (with initial checkpoint) without overwriting active_thread_id.
    const threadC = await startThread(client, {
      title: 'Session C: Background cleanup',
      project: 'repo',
      note: 'Started background cleanup',
      nextStep: 'Verify orphaned temp files',
      setActive: false,
    });
    expect(threadC.active).toBe(false);
    expect(threadC.checkpointId).toBeTruthy();
    expect((await storage.getActiveThread('repo'))?.id).toBe(threadB.threadId);
    expect(await storage.listCheckpoints({ threadId: threadC.threadId })).toHaveLength(1);

    // Completing Thread A via explicit threadId completes A cleanly without clearing B's active pointer.
    const completeA = await client.callTool({
      name: 'log_checkpoint',
      arguments: {
        threadId: threadA.threadId,
        summary: 'Merged OAuth PR into main',
        status: 'completed',
      },
    });
    expect(completeA.isError).toBeFalsy();
    const completedPayload = JSON.parse(textOf(completeA)) as {
      threadId: string;
      status: string;
      activeThreadCleared: boolean;
    };
    expect(completedPayload).toMatchObject({
      threadId: threadA.threadId,
      status: 'completed',
      activeThreadCleared: false,
    });
    expect((await storage.getThreadById(threadA.threadId))?.status).toBe('completed');
    expect((await storage.getActiveThread('repo'))?.id).toBe(threadB.threadId);
  });

  it('logs checkpoints with source=agent, optional nextStep, redaction, and matching project alias verification', async () => {
    const { client, storage } = await setup();

    const started = await startThread(client, {
      title: 'Auth implementation',
      project: 'WorkLog.git',
    });
    expect(started.projectId).toBe('worklog');
    expect(started.active).toBe(true);

    const first = await client.callTool({
      name: 'log_checkpoint',
      arguments: {
        threadId: started.threadId,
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
    expect(firstPayload.threadCreated).toBe(false);

    const second = await client.callTool({
      name: 'log_checkpoint',
      arguments: {
        threadId: started.threadId,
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

  it('infers project from cwd git config when starting a thread and records cwd branch only for matching repo', async () => {
    const { client } = await setup({
      cwd: path.resolve('/workspace/my-service'),
      readFile: (filePath) => {
        if (filePath.endsWith(path.join('.git', 'config'))) {
          return '[remote "origin"]\n  url = git@github.com:acme/billing-api.git\n';
        }
        if (filePath.endsWith(path.join('.git', 'HEAD'))) {
          return 'ref: refs/heads/feat/billing\n';
        }
        return null;
      },
    });

    const started = await startThread(client, { title: 'Billing migration' });
    expect(started.projectId).toBe('billing-api');
    expect(started.branch).toBe('feat/billing');

    const res = await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: started.threadId, summary: 'Started migration' },
    });
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(textOf(res)) as { projectId: string; branch: string | null };
    expect(payload.projectId).toBe('billing-api');
    expect(payload.branch).toBe('feat/billing');

    // Logging onto a thread from another project does not leak cwd's branch.
    const other = await startThread(client, { title: 'Other repo task', project: 'other-repo' });
    const otherLog = await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: other.threadId, summary: 'External update' },
    });
    expect(otherLog.isError).toBeFalsy();
    expect((JSON.parse(textOf(otherLog)) as { branch: string | null }).branch).toBeNull();
  });

  it('read_logs returns full threadIds in markdown and json, defaults active=true, and validates filters', async () => {
    const { client, storage } = await setup();

    const alpha = await startThread(client, { title: 'Alpha task', project: 'alpha', note: 'Active work' });
    const beta = await startThread(client, { title: 'Beta task', project: 'beta' });
    const doneRes = await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: beta.threadId, summary: 'Done work', status: 'completed' },
    });
    expect(doneRes.isError).toBeFalsy();

    const activeMd = await client.callTool({ name: 'read_logs', arguments: {} });
    expect(activeMd.isError).toBeFalsy();
    expect(textOf(activeMd)).toContain('alpha');
    expect(textOf(activeMd)).toContain(alpha.threadId);
    expect(textOf(activeMd)).not.toContain('beta');

    const completedJson = await client.callTool({
      name: 'read_logs',
      arguments: { status: 'completed', format: 'json' },
    });
    expect(completedJson.isError).toBeFalsy();
    const parsed = JSON.parse(textOf(completedJson)) as { threads: Array<{ id: string; projectId: string }> };
    expect(parsed.threads.map((t) => ({ id: t.id, projectId: t.projectId }))).toEqual([
      { id: beta.threadId, projectId: 'beta' },
    ]);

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
    expect(withArchived.threads.map((t) => t.id)).toEqual([beta.threadId]);
  });

  it.each(['markdown', 'json'] as const)('get_handoff (%s) attaches the update hint as a separate block and leaves content[0] untouched', async (format) => {
    const hint = { current: '0.1.0', latest: '0.1.2', command: 'npm install -g @worklog-sh/worklog@latest', note: 'n' };
    const updateNotifier: McpUpdateNotifier = {
      triggerBackgroundRefresh: () => undefined,
      consumeHintForTool: (toolName) => (toolName === 'get_handoff' ? hint : null),
    };
    const { client } = await setup({ cwd: '/workspace/alpha', updateNotifier });
    const started = await startThread(client, { title: 'Hint thread', project: 'alpha' });

    const result = await client.callTool({ name: 'get_handoff', arguments: { threadId: started.threadId, format } });
    const content = (result.content ?? []) as { type: string; text: string }[];
    expect(content).toHaveLength(2);
    expect(JSON.parse(content[1]?.text ?? '{}')).toEqual({ updateAvailable: hint });
    expect(content[0]?.text).not.toContain('updateAvailable');
    if (format === 'markdown') {
      expect(content[0]?.text).toContain('## WorkLog handoff:');
    } else {
      expect(JSON.parse(content[0]?.text ?? '{}')).toMatchObject({ kind: 'handoff' });
    }
  });

  it('get_handoff returns <500 token markdown or json with threadId, supports inferred cwd fallback, and rejects threadId+project', async () => {
    const { client } = await setup({ cwd: '/workspace/alpha' });

    const started = await startThread(client, { title: 'MCP refactor', project: 'alpha' });
    const loggedRes = await client.callTool({
      name: 'log_checkpoint',
      arguments: {
        threadId: started.threadId,
        summary: 'Refactored MCP handlers',
        nextStep: 'Run stdio E2E tests',
      },
    });
    expect(loggedRes.isError).toBeFalsy();
    const logged = JSON.parse(textOf(loggedRes)) as { threadId: string };

    const md = await client.callTool({
      name: 'get_handoff',
      arguments: { threadId: logged.threadId },
    });
    expect(md.isError).toBeFalsy();
    expect(textOf(md)).toContain('## WorkLog handoff:');
    expect(textOf(md)).toContain(`- Thread: ${logged.threadId}`);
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

    const gamma = await startThread(client, { title: 'Gamma task', project: 'gamma' });
    await client.callTool({
      name: 'log_checkpoint',
      arguments: { threadId: gamma.threadId, summary: 'Finished', status: 'completed' },
    });
    await storage.archiveCompletedThreads('2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');

    const archivedErr = await client.callTool({
      name: 'log_checkpoint',
      arguments: { summary: 'Try reopen archived', threadId: gamma.threadId },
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

  it('start_thread, switch_thread, and explicit log_checkpoint manage named threads and active-pointer clearing', async () => {
    const { client, storage } = await setup({ cwd: '/workspace/alpha' });

    const startedA = await startThread(client, {
      title: 'OAuth PKCE flow',
      project: 'alpha',
      note: 'Bootstrapped',
      branch: 'feat/oauth',
    });
    expect(startedA.title).toBe('OAuth PKCE flow');
    expect(startedA.branch).toBe('feat/oauth');
    expect(startedA.checkpointId).toBeTruthy();

    const startedB = await startThread(client, {
      title: 'Billing retries',
      project: 'alpha',
    });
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

    // Completing the active thread via explicit threadId clears active_thread_id.
    const completed = JSON.parse(
      textOf(
        await client.callTool({
          name: 'log_checkpoint',
          arguments: { threadId: startedA.threadId, project: 'alpha', summary: 'Shipped OAuth', status: 'completed', branch: 'dev' },
        }),
      ),
    ) as { threadId: string; branch: string | null; activeThreadCleared: boolean };
    expect(completed).toMatchObject({ threadId: startedA.threadId, branch: 'dev', activeThreadCleared: true });
    expect(await storage.getActiveThread('alpha')).toBeNull();
  });
});
