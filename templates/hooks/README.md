# Git Hook Templates

POSIX `#!/bin/sh` templates installed into local Git repositories by `src/hooks/`.

## Rules

- Keep scripts POSIX-compliant (`#!/bin/sh`, no bashisms) so they run on macOS, Linux, and Git Bash.
- Never block or fail Git: swallow errors and always exit `0`.
- Stay under 200 ms by backgrounding `worklog add` by default (`WORKLOG_HOOK_SYNC=1` forces synchronous execution for tests).
- Never create or switch threads; always append to the project's active thread with `--source git --branch "$BRANCH"`.
- Skip noise when `WORKLOG_SKIP_HOOKS=1` or when a rebase/`git am` is in progress.
- Scope is `post-commit` and `post-merge` (`post-checkout` is intentionally omitted to avoid branch-hop noise).
