import path from 'node:path';
import { SqliteStorageAdapter } from '../sqlite/sqlite-adapter.js';
import { runStorageAdapterContractTests } from './contract.js';
import { makeTempDir, removeDir } from './sqlite-helpers.js';

runStorageAdapterContractTests('sqlite (:memory:)', {
  create: () => new SqliteStorageAdapter({ type: 'sqlite', dbPath: ':memory:' }),
});

let directory: string | undefined;

runStorageAdapterContractTests('sqlite (file)', {
  create: () => {
    directory = makeTempDir();
    return new SqliteStorageAdapter({ type: 'sqlite', dbPath: path.join(directory, 'log.db') });
  },
  cleanup: () => {
    if (directory !== undefined) {
      removeDir(directory);
      directory = undefined;
    }
  },
});
