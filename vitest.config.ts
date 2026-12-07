import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Latency tests must not compete with the multi-process stress tests for CPU.
    fileParallelism: false,
  },
});
