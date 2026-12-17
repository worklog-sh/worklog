# cli/ui

Fail-closed terminal styling, ANSI-safe layout helpers, interactive pickers, and TTY renderers for human CLI sessions.

- `theme.ts` — color/unicode/interactivity gates (`shouldUseColor`, `shouldUseUnicode`, `canPromptInteractively`), 16-color theme-adaptive ANSI palette via Node's built-in `node:util` `styleText`, and `stripVTControlCharacters` alignment helpers.
- `picker.ts` — zero-dependency interactive arrow-key thread selector for bare `wl use` on interactive TTYs.
- `renderers.ts` — styled human-facing CLI views and one-line confirmations (plain/piped paths fall back to ANSI-free `src/core/views/` output).

**Rules**
- Never emit ANSI codes or interactive prompts when `mcp`, `--json`, `--jsonl`, `WORKLOG_SOURCE=git-hook`, `CI`, `NO_COLOR`, `TERM=dumb`, `--no-color`, `--plain`, or non-TTY streams apply.
- Never import SQLite or storage implementations (`src/storage/sqlite`, `src/storage/open`); type-only imports from `src/storage/contracts.js` are allowed. Never add heavy TUI runtime dependencies.
- Keep `src/core/views/` completely ANSI-free; all terminal styling lives here.
