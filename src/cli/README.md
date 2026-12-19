# cli

The `worklog` and `wl` commands. This folder reads the command line, calls core, and prints results. It holds no business rules.

- `router.ts` picks the command and turns errors into exit codes
- `commands/` has one file per command, listed in `commands/index.ts`
- `ui/` holds fail-closed terminal styling, ANSI-safe width helpers, pickers, and TTY renderers
- `project.ts` works out the project from `--project`, Git, `defaultProject`, or the folder name
- `browser.ts` opens URLs in the default browser with headless and error fallbacks
- `help.ts`, `version.ts`, `errors.ts`, `types.ts` are small helpers

## How a command is picked

1. No arguments runs `status` (so bare `wl` shows live status). `-h`, `--help`, or `help` shows help; `help <command>` shows that command's help.
2. `-v` or `--version` shows the version.
3. A registered command name runs that command.
4. Any planned reserved commands in `RESERVED_COMMANDS` say "not available yet".
5. `--` logs everything after it as a note: `wl -- daily standup`.
6. Anything else is a note for `add`, so `wl "fixed the build"` works. A single word that looks like a typo of a command (`wl daly`) is rejected instead.

## Exit codes

`0` success, `1` runtime problem (config file, storage, unexpected), `2` wrong usage (bad flag, missing note, invalid input).

## Adding a command

Create `commands/<name>.ts` exporting `handler: CommandHandler`, then add one line to `commands/index.ts`:

```ts
{ name: 'daily', usage: 'daily [--days <n>]', summary: 'Standup briefing', load: async () => (await import('./daily.js')).handler },
```

It shows up in `worklog --help` automatically. Get config with `ctx.loadConfig()` and storage with `ctx.openApp(config)`; always `close()` the app.

**Rules**
- Never import SQLite, `storage/sqlite`, or `storage/open`. Get storage only through `ctx.openApp`.
- Load handlers lazily so `--help` and `--version` stay fast.
- Results go to stdout, errors to stderr. Error messages never repeat the user's note or file paths.
