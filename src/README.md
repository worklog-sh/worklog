# src

TypeScript source. Strict mode, ESM, no `any`, no type assertions.

- `core/` ? deterministic domain services; see [core/README.md](core/README.md).
- `storage/` ? the `StorageAdapter` boundary and its implementations; see [storage/README.md](storage/README.md).
- `__tests__/` ? repository-wide architecture tests; see [__tests__/README.md](__tests__/README.md).

## Rules

- No LLM SDKs or AI calls anywhere.
- Only `storage/sqlite/` imports the SQLite driver; everything else goes through `StorageAdapter`.
- Tests live in a `__tests__/` folder next to the code they cover.
