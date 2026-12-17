# Legacy Git Hook Cleanup

Minimal, non-destructive uninstaller for legacy WorkLog Git hook blocks, invoked during `worklog init` to remove old `# >>> worklog-hook-start` ... `# <<< worklog-hook-end` blocks from `post-commit`, `post-merge`, and `post-checkout`.

## Architecture

- `types.ts` — public types, legacy hook list, marker constants, and `HookInstallerError`.
- `markers.ts` — pure string helper (`removeMarkerBlock`) that strips only WorkLog's delimited block and signals deletion when only whitespace or a bare `#!/bin/sh` shebang remains.
- `installer.ts` — resolves the effective hooks directory via `git rev-parse --git-path hooks` (supporting worktrees and `core.hooksPath`), guards against modifying Git-tracked `core.hooksPath` directories (such as `.husky/`), and removes legacy blocks non-destructively.

## Rules

- Never install Git hooks or ship hook script templates.
- Never import SQLite or `src/storage/`; this module operates purely on Git metadata and local hook files.
- Never dirty `git status` in shared repos: if `core.hooksPath` points to a tracked or unignored directory inside the worktree, return `action: 'skipped'` with `skipReason: 'tracked-hooks-path'` and a warning.
- Never follow symlinks or modify non-regular hook targets: skip them with `skipReason: 'unsafe-hook-path'` and preserve file mode when rewriting mixed hooks atomically.
