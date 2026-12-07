import { describe, expect, it } from 'vitest';
import { ConnectionError, StorageError } from '../errors.js';
import { createStorageAdapter } from '../factory.js';
import type { StorageConfig } from '../types.js';

describe('createStorageAdapter', () => {
  it('constructs the configured in-memory adapter without initializing it', async () => {
    const adapter = createStorageAdapter({ type: 'memory' });

    expect(adapter.kind).toBe('memory');
    await expect(adapter.getThreadById('missing')).rejects.toBeInstanceOf(ConnectionError);
  });

  it('constructs the SQLite adapter without opening the database', async () => {
    const adapter = createStorageAdapter({ type: 'sqlite', dbPath: ':memory:' });

    expect(adapter.kind).toBe('sqlite');
    await expect(adapter.getThreadById('missing')).rejects.toBeInstanceOf(ConnectionError);
  });

  it('rejects unknown runtime adapter types with the standardized error', () => {
    const config: StorageConfig = { type: 'memory' };
    Reflect.set(config, 'type', 'future-adapter');

    try {
      createStorageAdapter(config);
      throw new Error('Expected the unknown adapter type to be rejected.');
    } catch (error) {
      expect(error).toBeInstanceOf(StorageError);
      expect(error).toMatchObject({ code: 'UNSUPPORTED_ADAPTER' });
    }
  });
});
