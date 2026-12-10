# Hook & Template Tests

Automated tests for `src/hooks/`, `templates/hooks/`, and `templates/skills/`.

- `installer.test.ts` — temp-repo tests for fresh install, existing-hook preservation, idempotency, worktrees, tracked `core.hooksPath` protection, and uninstall.
- `hooks-runtime.test.ts` — executes the POSIX `post-commit` hook in temp Git repos with stub `worklog` binaries, verifying commit/PR merge classification, skip guards, silent exit `0`, and `<200ms` latency.
- `templates.test.ts` — lints `templates/skills/SKILL.md` for line count (`<150`), required CLI commands, and zero secrets/URLs/local paths.
