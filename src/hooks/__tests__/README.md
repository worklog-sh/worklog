# Hook Cleanup & Template Tests

Automated tests for `src/hooks/` and `templates/skills/`.

- `installer.test.ts` — temp-repo tests for `removeMarkerBlock`, `resolveHooksDir`, and `uninstallHooks` (WorkLog-only deletion, mixed-hook preservation, idempotency, worktrees, tracked `core.hooksPath` protection, symlink safety, and `dryRun`).
- `templates.test.ts` — verifies `templates/hooks/` does not exist, `templates/skills/SKILL.md` line count (`<150`), explicit `threadId`/lifecycle/blocked-pivot/`completed` guidance, zero passive-hook claims, zero secrets/URLs/local paths, and `package.json` `"files"` packaging.
