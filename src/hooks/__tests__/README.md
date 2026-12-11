# Hook & Template Tests

Automated tests for `src/hooks/`, `templates/hooks/`, and `templates/skills/`.

- `installer.test.ts` — temp-repo tests for fresh install, existing-hook preservation, idempotency, worktrees, tracked `core.hooksPath` protection, and uninstall.
- `hooks-runtime.test.ts` — executes the POSIX `post-commit` and `post-merge` hooks in temp Git repos with stub `worklog` binaries, verifying commit/merge classification, squash-merge and skip guards, silent exit `0`, and `<200ms` latency.
- `templates.test.ts` — verifies `templates/skills/SKILL.md` line count (`<150`), required CLI commands, zero secrets/URLs/local paths across all templates, and `package.json` `"files"` packaging.
