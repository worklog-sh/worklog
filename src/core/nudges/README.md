# nudges

Local-first, once-ever CLI nudges (currently the post-work-week GitHub star prompt).

- `types.ts` — constants, public repo URL, env var names, and state/context types
- `state.ts` — atomic `0o600` read/merge persistence for `~/.worklog/nudge-state.json`
- `guards.ts` — day-tracking and display suppression rules (CI, TTY, JSON, opt-outs, command eligibility)
- `index.ts` — `maybeShowStarNudge` entrypoint and barrel exports

**Rules**
- Never touch SQLite or make network calls from this folder.
- Never write to `stdout`; all CLI output goes through `writeStderr`.
- Never throw; failures degrade silently so CLI commands are unaffected.
