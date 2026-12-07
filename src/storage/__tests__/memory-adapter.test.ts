import { InMemoryStorageAdapter } from '../memory-adapter.js';
import { runStorageAdapterContractTests } from './contract.js';

runStorageAdapterContractTests('in-memory', {
  create: () => new InMemoryStorageAdapter(),
});
