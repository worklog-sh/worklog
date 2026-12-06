import { describe, expect, it, vi } from 'vitest';
import { archiveStaleFinishedThreads } from '../archive.js';

describe('archiveStaleFinishedThreads', () => {
  it('passes the 14-day cutoff to the storage adapter', async () => {
    const archiveFinishedThreads = vi.fn().mockResolvedValue(3);

    await expect(
      archiveStaleFinishedThreads(
        { archiveFinishedThreads },
        new Date('2025-01-15T12:00:00.000Z'),
      ),
    ).resolves.toBe(3);

    expect(archiveFinishedThreads).toHaveBeenCalledWith('2025-01-01T12:00:00.000Z');
  });

  it('rejects an invalid reference date', async () => {
    await expect(
      archiveStaleFinishedThreads({ archiveFinishedThreads: vi.fn() }, new Date(NaN)),
    ).rejects.toThrow('valid date');
  });
});
