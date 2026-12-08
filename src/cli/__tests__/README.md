# cli tests

Tests for `cli/`. Most run the CLI in-process with in-memory storage (`harness.ts`).

- `project.test.ts` creates throwaway Git repos in the temp folder

**Rule:** never touch the real `~/.worklogrc` or `~/.worklog`; use temp folders.
