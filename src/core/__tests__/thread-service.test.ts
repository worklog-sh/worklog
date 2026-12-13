import { describe, expect, it, vi } from 'vitest';
import { ValidationError } from '../../storage/errors.js';
import type { RecordCheckpointCommand, RecordCheckpointResult } from '../../storage/types.js';
import {
  createThreadService,
  displayTitle,
  matchOpenThreads,
  sanitizeBranch,
  toRecordCommand,
} from '../thread-service.js';
import { redactText } from '../redaction.js';

describe('redactText', () => {
  it('redacts credentials, private keys, emails, and environment values', () => {
    const text = [
      'Bearer abc.def.ghi',
      'api_key="example-secret-value"',
      'developer@example.test',
      '-----BEGIN PRIVATE KEY-----private-material-----END PRIVATE KEY-----',
      'WORKLOG_TOKEN=example-value',
    ].join('\n');

    const result = redactText(text);

    expect(result).not.toContain('abc.def.ghi');
    expect(result).not.toContain('example-secret-value');
    expect(result).not.toContain('developer@example.test');
    expect(result).not.toContain('private-material');
    expect(result).not.toContain('WORKLOG_TOKEN=example-value');
    expect(result.match(/\[REDACTED:[A-Z0-9_]+\]/g)).toHaveLength(5);
  });

  it('applies configured custom patterns', () => {
    expect(
      redactText('ticket-12345 ticket-67890', {
        customPatterns: [/ticket-\d+/],
      }),
    ).toBe('[REDACTED:CUSTOM] [REDACTED:CUSTOM]');
  });

  it('redacts values under quoted credential keys in JSON', () => {
    const text = '{"api_key":"example-secret\\\"suffix","password": "other-secret"}';
    const result = redactText(text);

    expect(result).not.toContain('example-secret');
    expect(result).not.toContain('suffix');
    expect(result).not.toContain('other-secret');
    expect(result.match(/\[REDACTED:SECRET\]/g)).toHaveLength(2);
  });

  it('redacts recognizable AWS, Google, and provider API-key formats', () => {
    const credentials = [
    `AKIA${'A'.repeat(16)}`,
    `AIza${'b'.repeat(35)}`,
    `sk-${'c'.repeat(24)}`,
    `ghp_${'d'.repeat(24)}`,
    ].join(' ');

    expect(redactText(credentials)).toBe(
    '[REDACTED:AWS_KEY] [REDACTED:GOOGLE_KEY] [REDACTED:OPENAI_KEY] [REDACTED:GITHUB_TOKEN]',
    );
  });
});

const CONTEXT = { id: 'cp-1', threadId: 'thread-1', createdAt: '2025-01-01T00:00:00.000Z' };

describe('toRecordCommand', () => {
  it('redacts summary, next step, and title before they reach storage', () => {
    const command = toRecordCommand(
      {
        source: 'manual',
        project: 'WorkLog',
        summary: 'Contact developer@example.test',
        nextStep: 'Use api_key=example-secret-value',
        title: 'Mail developer@example.test',
      },
      CONTEXT,
    );

    expect(command.checkpoint).toMatchObject({
      summary: 'Contact [REDACTED:EMAIL]',
      nextStep: 'Use api_key=[REDACTED:SECRET]',
    });
    expect(command.target).toMatchObject({ newThread: { title: 'Mail [REDACTED:EMAIL]' } });
  });

  it('normalizes omitted or blank nextStep to undefined', () => {
    const blank = toRecordCommand(
      { source: 'manual', project: 'worklog', summary: 'Quick note', nextStep: '   ' },
      CONTEXT,
    );
    expect('nextStep' in blank.checkpoint).toBe(false);
  });

  it('defaults the type from the status and the title from the redacted summary', () => {
    const command = toRecordCommand(
      { source: 'manual', project: 'worklog', status: 'blocked', summary: 'Waiting  on\nreview' },
      CONTEXT,
    );

    expect(command.checkpoint.type).toBe('blocked');
    expect(command.status).toBe('blocked');
    expect(command.target).toMatchObject({ newThread: { id: 'thread-1', title: 'Waiting on review' } });
  });

  it('normalizes the project, preferring the remote URL for the key, and stamps branch on checkpoint', () => {
    const command = toRecordCommand(
      {
        source: 'git',
        project: 'WorkLog CLI',
        remoteUrl: 'git@github.com:worklog-sh/WorkLog.git',
        branch: 'main',
        summary: 'Commit',
      },
      CONTEXT,
    );

    expect(command.checkpoint).toMatchObject({ branch: 'main' });
    expect(command.target).toEqual({
      kind: 'resolve',
      project: { key: 'worklog', displayName: 'WorkLog CLI', remoteUrl: 'git@github.com:worklog-sh/WorkLog.git' },
      newThread: { id: 'thread-1', title: 'Commit' },
    });
  });

  it('keeps credentials and parent folders out of stored project fields', () => {
    const command = toRecordCommand(
      {
        source: 'git',
        project: 'C:\\Users\\dev\\repos\\WorkLog',
        remoteUrl: 'https://user:secret@github.com/worklog-sh/worklog.git',
        summary: 'Commit',
      },
      CONTEXT,
    );

    expect(command.target).toMatchObject({
      project: { key: 'worklog', displayName: 'WorkLog', remoteUrl: 'https://github.com/worklog-sh/worklog.git' },
    });
  });

  it('redacts query tokens, private hosts, and ANSI/Bidi/tag chars from stored project and checkpoint fields', () => {
    const command = toRecordCommand(
      {
        source: 'git',
        project: 'demo-\x1b[31mred\x1b[0m',
        remoteUrl: 'https://git.corp.internal/org/repo.git?token=secret123',
        summary: 'Fixed \x1b]8;;https://evil.test\x07link\x1b]8;;\x07 \u202Espoof\u{E0041}',
        nextStep: 'Verify \x1b[2Jclean',
      },
      CONTEXT,
    );

    expect(command.checkpoint.summary).toBe('Fixed link spoof');
    expect(command.checkpoint.nextStep).toBe('Verify clean');
    expect(command.target).toMatchObject({
      project: {
        displayName: 'demo-red',
        remoteUrl: '[REDACTED:INTERNAL_URL]',
      },
    });
  });

  it('targets an explicit thread without needing a project', () => {
    const command = toRecordCommand({ source: 'agent', threadId: 'existing', summary: 'Done', type: 'completed' }, CONTEXT);

    expect(command.target).toEqual({ kind: 'thread', threadId: 'existing' });
    expect(command.checkpoint.type).toBe('completed');
  });

  it('rejects input with neither a thread ID nor a project', () => {
    expect(() => toRecordCommand({ source: 'manual', summary: 'Orphan' }, CONTEXT)).toThrow(ValidationError);
  });
});

const stubStorage = (
  recordCheckpoint: (command: RecordCheckpointCommand) => Promise<RecordCheckpointResult>,
) => ({
  recordCheckpoint,
  ensureProject: vi.fn(),
  findProject: vi.fn(),
  createThread: vi.fn(),
  getActiveThread: vi.fn(),
  setActiveThread: vi.fn(),
  listThreads: vi.fn(),
});

describe('createThreadService', () => {
  it('stamps IDs and time, then delegates one atomic recordCheckpoint call', async () => {
    const recordCheckpoint = vi.fn(async (command: RecordCheckpointCommand) => ({ command }) as unknown as RecordCheckpointResult);
    const ids = ['cp-generated', 'thread-generated'];
    const service = createThreadService({
      storage: stubStorage(recordCheckpoint),
      now: () => new Date('2025-02-01T10:00:00.000Z'),
      newId: () => ids.shift() ?? 'unexpected',
    });

    await service.record({ source: 'manual', project: 'worklog', summary: 'Note' });

    expect(recordCheckpoint).toHaveBeenCalledOnce();
    expect(recordCheckpoint.mock.calls[0]?.[0]).toMatchObject({
      checkpoint: { id: 'cp-generated', createdAt: '2025-02-01T10:00:00.000Z', type: 'progress' },
      target: { kind: 'resolve', newThread: { id: 'thread-generated' } },
    });
  });

  it('keeps a caller-supplied checkpoint ID and timestamp for deterministic hook retries', async () => {
    const recordCheckpoint = vi.fn(async (command: RecordCheckpointCommand) => ({ command }) as unknown as RecordCheckpointResult);
    const service = createThreadService({ storage: stubStorage(recordCheckpoint), newId: () => 'thread-generated' });

    await service.record({
      source: 'git',
      project: 'worklog',
      summary: 'Commit',
      id: 'git-commit-abc123',
      createdAt: '2025-03-01T00:00:00.000Z',
    });

    expect(recordCheckpoint.mock.calls[0]?.[0].checkpoint).toMatchObject({
      id: 'git-commit-abc123',
      createdAt: '2025-03-01T00:00:00.000Z',
    });
  });
  it('surfaces redactedRules when redaction occurs and omits it when clean', async () => {
    const recordCheckpoint = vi.fn(async (command: RecordCheckpointCommand) => ({ command }) as unknown as RecordCheckpointResult);
    const service = createThreadService({ storage: stubStorage(recordCheckpoint), newId: () => 'id-1' });

    const clean = await service.record({ source: 'manual', project: 'worklog', summary: 'Clean note' });
    expect('redactedRules' in clean).toBe(false);

    const redacted = await service.record({
      source: 'manual',
      project: 'worklog',
      summary: 'Connected to 10.0.0.5',
      nextStep: 'Email dev@example.com',
    });
    expect(redacted.redactedRules).toEqual(['PRIVATE_IPV4', 'EMAIL_ADDRESS']);
  });
});

describe('sanitizeBranch, displayTitle, and matchOpenThreads', () => {
  it('sanitizes branch names, strips control chars, drops HEAD/empty, and redacts secrets', () => {
    expect(sanitizeBranch('  feat/auth\n\t ')).toBe('feat/auth');
    expect(sanitizeBranch('HEAD')).toBeUndefined();
    expect(sanitizeBranch('   ')).toBeUndefined();
    expect(sanitizeBranch(`feat/${'a'.repeat(300)}`)?.length).toBe(255);
    expect(sanitizeBranch('feat/user@example.test')).toBe('feat/[REDACTED:EMAIL]');
  });

  it('falls back cleanly when legacy thread titles are blank or missing', () => {
    expect(displayTitle({ title: '  OAuth\nflow  ', latestSummary: 'ignored' })).toBe('OAuth flow');
    expect(displayTitle({ title: '   ', latestSummary: 'Fallback summary' })).toBe('Fallback summary');
    expect(displayTitle({ title: '', latestSummary: undefined })).toBe('(untitled)');
  });

  it('matches open threads by exact ID, then ID prefix, then case-insensitive title substring', () => {
    const threads = [
      { id: 'abc111', projectId: 'p', title: 'Auth login', status: 'in_progress', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' },
      { id: 'abc222', projectId: 'p', title: 'Auth logout', status: 'blocked', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' },
      { id: 'def333', projectId: 'p', title: 'Billing', status: 'in_progress', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' },
    ] as const;

    expect(matchOpenThreads(threads, 'abc111').map((t) => t.id)).toEqual(['abc111']);
    expect(matchOpenThreads(threads, 'DEF').map((t) => t.id)).toEqual(['def333']);
    expect(matchOpenThreads(threads, 'abc').map((t) => t.id)).toEqual(['abc111', 'abc222']);
    expect(matchOpenThreads(threads, 'LOGIN').map((t) => t.id)).toEqual(['abc111']);
    expect(matchOpenThreads(threads, 'auth').map((t) => t.id)).toEqual(['abc111', 'abc222']);
    expect(matchOpenThreads(threads, 'missing')).toEqual([]);
  });
});