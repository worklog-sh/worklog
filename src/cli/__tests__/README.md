# cli tests

Tests for `cli/`. Most run the CLI in-process with in-memory storage (`harness.ts`).

- `bin.e2e.test.ts` builds `dist/` and runs the real `dist/bin.js`, checking exit codes and that a capture finishes in under 1 second
- `project.test.ts` and `branch-drift.test.ts` create throwaway Git repos in the temp folder

**Rule:** never touch the real `~/.worklogrc` or `~/.worklog`; use temp folders.
