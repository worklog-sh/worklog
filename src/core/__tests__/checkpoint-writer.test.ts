import { describe, expect, it, vi } from 'vitest';
import type { Checkpoint } from '../../storage/types.js';
import { createCheckpointWriter } from '../checkpoint-writer.js';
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
    expect(result.match(/\[REDACTED\]/g)).toHaveLength(5);
  });

  it('applies configured custom patterns', () => {
    expect(
      redactText('ticket-12345 ticket-67890', {
        customPatterns: [/ticket-\d+/],
      }),
    ).toBe('[REDACTED] [REDACTED]');
  });

  it('redacts values under quoted credential keys in JSON', () => {
    const text = '{"api_key":"example-secret\\\"suffix","password": "other-secret"}';
    const result = redactText(text);

    expect(result).not.toContain('example-secret');
    expect(result).not.toContain('suffix');
    expect(result).not.toContain('other-secret');
    expect(result.match(/\[REDACTED\]/g)).toHaveLength(2);
  });

  it('redacts recognizable AWS, Google, and provider API-key formats', () => {
    const credentials = [
    `AKIA${'A'.repeat(16)}`,
    `AIza${'b'.repeat(35)}`,
    `sk-${'c'.repeat(24)}`,
    `ghp_${'d'.repeat(24)}`,
    ].join(' ');

    expect(redactText(credentials)).toBe(
    '[REDACTED] [REDACTED] [REDACTED] [REDACTED]',
    );
  });
});

describe('createCheckpointWriter', () => {
  it('redacts summary and next step before calling storage', async () => {
    const checkpoint: Checkpoint = {
      id: 'checkpoint-redacted',
      threadId: 'thread-redacted',
      source: 'manual',
      type: 'progress',
      summary: 'Contact developer@example.test',
      nextStep: 'Use api_key=example-secret-value',
      createdAt: '2025-01-01T00:00:00.000Z',
    };
    const appendCheckpoint = vi.fn(async (value: Checkpoint) => value);
    const writer = createCheckpointWriter({ appendCheckpoint });

    await expect(writer.append(checkpoint)).resolves.toMatchObject({
      summary: 'Contact [REDACTED]',
      nextStep: 'Use api_key=[REDACTED]',
    });
    expect(appendCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: 'Contact [REDACTED]',
        nextStep: 'Use api_key=[REDACTED]',
      }),
    );
    expect(checkpoint.summary).toContain('developer@example.test');
  });
});
