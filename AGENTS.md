# WorkLog — Agent Instructions (`AGENTS.md`)

WorkLog is a **local-first, open-source context memory layer** for AI-native developers working across many repos, terminals, and AI agents. It sits below Jira/Linear and above AI chat history, and keeps humans and their agents in sync on what is active, blocked, and next.

- **BYOA (Bring Your Own Agent):** WorkLog is 100% deterministic. All reasoning and summarization happen in the user's own agent (Claude Code, Cursor, Copilot, Gemini, …).
- **Phase 1 (now, open source):** local CLI, SQLite storage, Git hooks, local MCP server, agent skill templates. Target user: AI-native developers.
- **Phase 2 (future, paid):** cross-device sync, team memory, Slack/Linear rollups, enterprise SSO/redaction.

## Architecture

```text
User's own agent ──(MCP stdio / CLI)──▶ CLI (worklog / wl) │ MCP server │ Git hooks
                                                  ▼
                        Core: threads & checkpoints, redactor, formatters, telemetry
                                                  ▼
                        StorageAdapter ──▶ SQLite (~/.worklog/log.db, WAL)  [Phase 2: cloud]
```

## Non-negotiable rules

1. **Zero LLM.** Never import an LLM SDK, call an AI API, or require a model API key. Every CLI command and MCP tool is deterministic.
2. **Storage isolation.** CLI, hooks, MCP, and core code never import SQLite. All persistence goes through `StorageAdapter`.
3. **Concurrent-safe storage.** SQLite runs in WAL mode with busy timeouts; writes take under 50 ms.
4. **Git hooks** finish in under 200 ms and always `exit 0`.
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
