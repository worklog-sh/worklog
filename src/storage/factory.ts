import type { StorageAdapter } from './adapter.js';
import { StorageError } from './errors.js';
import { InMemoryStorageAdapter } from './memory-adapter.js';
import { SqliteStorageAdapter } from './sqlite/sqlite-adapter.js';
import type { StorageConfig } from './types.js';

export type AdapterConstructor<T extends StorageConfig = StorageConfig> = (
  config: T
) => StorageAdapter;

export function createStorageAdapter(config: StorageConfig): StorageAdapter {
  switch (config.type) {
    case 'memory':
      return new InMemoryStorageAdapter();
    case 'sqlite':
      return new SqliteStorageAdapter(config);
    default:
      throw new StorageError(
        'The configured storage adapter is not supported.',
        'UNSUPPORTED_ADAPTER',
      );
  }
}
