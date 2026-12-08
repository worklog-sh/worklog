# fixtures

- `concurrent-worker.ts` ? one worker process for concurrency tests. Arguments: `<mode> <dbPath> [workerId] [count] [extra]`.
  Modes: `write`, `read`, `hook`, `init`, `replay`. It prints one JSON line with its result.

## Rules

- Spawn workers with `runWorker` from `../sqlite-helpers.ts`.
- `hook` mode must behave like a real Git hook: no replay, spool on `ConnectionError`.
