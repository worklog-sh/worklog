import { describe, expect, it, vi } from 'vitest';
import { ValidationError } from '../../storage/errors.js';
import type { RecordCheckpointCommand, RecordCheckpointResult } from '../../storage/types.js';
import { createThreadService, toRecordCommand } from '../thread-service.js';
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

  it('normalizes the project, preferring the remote URL for the key', () => {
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

    expect(command.target).toEqual({
      kind: 'resolve',
      project: { key: 'worklog', displayName: 'WorkLog CLI', remoteUrl: 'git@github.com:worklog-sh/WorkLog.git' },
      branch: 'main',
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

  it('targets an explicit thread without needing a project', () => {
    const command = toRecordCommand({ source: 'agent', threadId: 'existing', summary: 'Done', type: 'completed' }, CONTEXT);

    expect(command.target).toEqual({ kind: 'thread', threadId: 'existing' });
    expect(command.checkpoint.type).toBe('completed');
  });

  it('rejects input with neither a thread ID nor a project', () => {
    expect(() => toRecordCommand({ source: 'manual', summary: 'Orphan' }, CONTEXT)).toThrow(ValidationError);
  });
});

describe('createThreadService', () => {
  it('stamps IDs and time, then delegates one atomic recordCheckpoint call', async () => {
    const recordCheckpoint = vi.fn(async (command: RecordCheckpointCommand) => ({ command }) as unknown as RecordCheckpointResult);
    const ids = ['cp-generated', 'thread-generated'];
    const service = createThreadService({
      storage: { recordCheckpoint },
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
    const service = createThreadService({ storage: { recordCheckpoint }, newId: () => 'thread-generated' });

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
    const service = createThreadService({ storage: { recordCheckpoint }, newId: () => 'id-1' });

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