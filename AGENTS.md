# WorkLog — Agent Instructions (`AGENTS.md`)

WorkLog is a **local-first, open-source context memory layer** for AI-native developers working across many repos, terminals, and AI agents. It sits below Jira/Linear and above AI chat history, and keeps humans and their agents in sync on what is active, blocked, and next.

- **BYOA (Bring Your Own Agent):** WorkLog is 100% deterministic. All reasoning and summarization happen in the user's own agent (Claude Code, Cursor, Copilot, Gemini, …).
- **Phase 1 (now, open source):** local CLI, SQLite storage, local MCP server, agent skill templates. Target user: AI-native developers.
- **Phase 2 (future, paid):** cross-device sync, team memory, Slack/Linear rollups, enterprise SSO/redaction.

## Architecture

```text
User's own agent ──(MCP stdio / CLI)──▶ CLI (worklog / wl) │ MCP server
                                                  ▼
                        Core: threads & checkpoints, redactor, formatters, telemetry
                                                  ▼
                        StorageAdapter ──▶ SQLite (~/.worklog/log.db, WAL)  [Phase 2: cloud]
```

### Data model (2-level Thread + Checkpoint)

- **Threads = single tasks / user stories (decoupled from Git branches):** Each `Thread` represents one logical task or user story with a human-readable `title`. Never bind a `Thread` 1:1 to a Git branch—developers hop branches for the same task (e.g., pulling `pre-prod` into `dev` to resolve merge conflicts), so switching branches must never auto-split or create a new thread.
- **Explicit thread targeting for MCP, active pointer for single-session CLI:** Each project tracks one currently active `Thread` for default CLI shorthand writes (`wl "<note>"`, `wl done`). MCP `log_checkpoint` **requires an explicit `threadId`** (no fallback to `active_thread_id` and no implicit auto-creation) so concurrent sessions in the same repo never contaminate each other; CLI users running parallel sessions pass `--thread <id>`. Passive Git hooks are no longer installed (`worklog init` strips legacy WorkLog hook blocks non-destructively). Threads change only on explicit task transitions: `wl start "<title>"` / `start_thread`, `wl use [<title|id>]` / `switch_thread`, or `wl done ["<note>"] [--thread <id>]` / `log_checkpoint({ threadId, status: "completed" })`.
- **Git branch as checkpoint metadata:** Store the current Git branch as optional metadata (`branch: string | null`) on each `Checkpoint`, not as the `Thread`'s identity key. `worklog read`, `worklog daily`, `worklog handoff`, and MCP tools surface `Thread.title` and `Checkpoint.branch` cleanly when present.
- **Sticky `next_step` rule:** Quick manual notes without `--next` (and any existing `source: 'git'` checkpoints) have `next_step: null` and must never overwrite or hide an active semantic `next_step` on the thread. `worklog daily`, `worklog handoff`, and thread summaries surface the thread's latest non-null `next_step`, cleared only when the thread is marked `completed` (e.g., `wl done` or `log_checkpoint` with `status: "completed"`) or superseded by a newer non-null `next_step`.

## Non-negotiable rules

1. **Zero LLM.** Never import an LLM SDK, call an AI API, or require a model API key. Every CLI command and MCP tool is deterministic.
2. **Storage isolation.** CLI, hooks, MCP, and core code never import SQLite. All persistence goes through `StorageAdapter`.
3. **Concurrent-safe storage.** SQLite runs in WAL mode with busy timeouts; writes take under 50 ms.
4. **No cross-thread drift.** MCP `log_checkpoint` always requires an explicit `threadId`, and `worklog init` never installs Git hooks (only cleans up legacy WorkLog marker blocks safely).
5. **Redact before writing.** Every checkpoint `summary` and `nextStep` is redacted before it reaches storage.
6. **Privacy-first telemetry.** Anonymous, opt-out, fire-and-forget, with no repo, path, or content data.
7. **Config isolation.** User settings live in `~/.worklogrc` or env vars. Never hardcode tokens, URLs, or personal paths.

## Out of scope for Phase 1

Do not add: LLM SDKs or AI calls; auth, OAuth, or billing; cloud databases, sync servers, or multi-tenant APIs; web dashboards, Electron apps, or Slack/Linear integrations; Google Sheets or Apps Script (legacy prototype only).

## Code style

- Prefer `const` arrow functions for named functions and helpers.
- Keep class and object methods in method syntax. Use function declarations only when hoisting or another language requirement needs them.
- Comments: one line max, only when needed; longer context goes in the folder README.
- Every folder has a short, plain-language `README.md` with context and rules; keep it current.
- Full standards: [CODE_STANDARDS.md](CODE_STANDARDS.md).

## Skills (load when relevant)

Detailed guidance lives in on-demand skills. If your agent does not support skills, read the file directly when the trigger applies.

| Skill | Load when | File |
| :--- | :--- | :--- |
| `spec-authoring` | Creating or revising any spec or design doc (**mandatory**: ask design questions first) | [.github/skills/spec-authoring/SKILL.md](.github/skills/spec-authoring/SKILL.md) |
| `worklog-domain` | Working on the data model, storage, core, CLI, hooks, or MCP | [.github/skills/worklog-domain/SKILL.md](.github/skills/worklog-domain/SKILL.md) |
| `privacy-telemetry` | Touching redaction, telemetry, error messages, or anything that stores or sends user data | [.github/skills/privacy-telemetry/SKILL.md](.github/skills/privacy-telemetry/SKILL.md) |
| `pr-review-workflow` | After completing any implementation (**mandatory**: open a PR to `main` from a new branch and run a DoD-only senior code-reviewer subagent) | [.github/skills/pr-review-workflow/SKILL.md](.github/skills/pr-review-workflow/SKILL.md) |
