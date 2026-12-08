import { describe, expect, it, vi } from 'vitest';
import { archiveStaleCompletedThreads } from '../archive.js';

describe('archiveStaleCompletedThreads', () => {
  it('passes the 14-day cutoff and the archive time to the storage adapter', async () => {
    const archiveCompletedThreads = vi.fn().mockResolvedValue(3);

    await expect(
      archiveStaleCompletedThreads({ archiveCompletedThreads }, new Date('2025-01-15T12:00:00.000Z')),
    ).resolves.toBe(3);

    expect(archiveCompletedThreads).toHaveBeenCalledWith('2025-01-01T12:00:00.000Z', '2025-01-15T12:00:00.000Z');
  });

  it('accepts a custom retention window', async () => {
    const archiveCompletedThreads = vi.fn().mockResolvedValue(0);

    await archiveStaleCompletedThreads({ archiveCompletedThreads }, new Date('2025-01-15T12:00:00.000Z'), 7);

    expect(archiveCompletedThreads).toHaveBeenCalledWith('2025-01-08T12:00:00.000Z', '2025-01-15T12:00:00.000Z');
  });

  it('rejects an invalid reference date', async () => {
    await expect(
      archiveStaleCompletedThreads({ archiveCompletedThreads: vi.fn() }, new Date(NaN)),
    ).rejects.toThrow('valid date');
  });
});