# core tests

Unit tests for `src/core`, using `vi.fn()` stubs of the `StorageAdapter` methods each service needs.

## Rules

- Do not touch the filesystem or SQLite here; storage behavior is tested in `src/storage/__tests__`.
