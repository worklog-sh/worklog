# core

Deterministic domain services built on `StorageAdapter`.

- `checkpoint-writer.ts` ? redacts `summary` and `nextStep`, then appends the checkpoint.
- `redaction.ts` ? secret and token redaction rules.
- `archive.ts` ? archives finished threads after 14 days.

## Rules

- Depend on `StorageAdapter` (or a `Pick` of it), never on a concrete adapter or driver.
- Every write of user text goes through redaction first; see the `privacy-telemetry` skill.
