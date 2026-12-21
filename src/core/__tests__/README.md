# core tests

Tests for `core/`. They use fake storage (and throwaway temp Git repos in `git-branch.test.ts` and `branch-drift.test.ts`), never touching the real `~/.worklog`.

**Rule:** storage behavior is tested in `src/storage/__tests__`, not here.
