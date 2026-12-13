# Git Hook Installer

Standalone, idempotent Git hook installer and uninstaller for WorkLog (`WL-11`), called by `worklog init` (`WL-09`).

## Architecture

- `types.ts` — public types, marker constants, and `HookInstallerError`.
- `markers.ts` — pure string helpers for wrapping, upserting, and removing `# >>> worklog-hook-start` ... `# <<< worklog-hook-end` blocks.
- `installer.ts` — resolves the effective hooks directory via `git rev-parse --git-path hooks` (supporting worktrees and `core.hooksPath`), guards against modifying Git-tracked `core.hooksPath` directories (such as `.husky/`), and installs/uninstalls hooks non-destructively.

## Rules

- Never import SQLite or `src/storage/`; this module operates purely on Git metadata and local hook files.
- Always append WorkLog's block at EOF for existing local hooks; note that user scripts calling `exit` or `exec` before EOF will short-circuit the appended block.
- Never dirty `git status` in shared repos: if `core.hooksPath` points to a tracked or unignored directory inside the worktree, return `action: 'skipped'` with `skipReason: 'tracked-hooks-path'` and a warning.
- Never follow symlinks or modify non-regular hook targets: skip them with `skipReason: 'unsafe-hook-path'` and write regular hooks atomically.
