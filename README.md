# WorkLog

[![npm](https://img.shields.io/npm/v/%40worklog-sh%2Fworklog)](https://www.npmjs.com/package/@worklog-sh/worklog)
[![Node.js >=22.14.0](https://img.shields.io/badge/node-%3E%3D22.14.0-339933)](package.json)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Zero LLM · Local-First](https://img.shields.io/badge/AI%20calls-0%20(BYOA)-111111)](#privacy--local-first)
[![Official MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.worklog--sh%2Fworklog-6E56CF)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.worklog-sh/worklog)
[![Glama MCP Server](https://img.shields.io/badge/Glama-MCP%20Server-0F172A)](https://glama.ai/mcp/servers/worklog-sh/worklog)
[![mcpservers.org](https://img.shields.io/badge/mcpservers.org-listed-2563EB)](https://mcpservers.org/servers/worklog-sh/worklog)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-worklog-sh-worklog-72b8a9b0/badge.svg)](https://www.tensorblock.co/mcp/servers/github-worklog-sh-worklog-72b8a9b0)

**Shared, local-first memory for you and your AI coding agents—like `git status` across every repo, with instant `<500`-token handoffs.**

Jira and Linear are too heavy for hour-to-hour context. AI chat history disappears the moment you open a new session or switch tools. WorkLog keeps a fast local log of what is **active**, **blocked**, and **next** across all your repos and agents—with **zero LLM calls** and **zero API keys**.

---

## Quickstart

Requires **Node.js `>=22.14.0`**. Install globally (gives you both `worklog` and `wl`) or run directly with `npx`:

```sh
npm install -g @worklog-sh/worklog
worklog init
wl start "my task"
```

Or try it in one shot, then start your first task with `wl start "my task"` (or run `wl` for live status):

```sh
npx @worklog-sh/worklog init
```

<p align="center">
  <img src="assets/demo-init.gif" alt="One-command WorkLog setup wiring local SQLite, MCP servers, and agent skills" width="700" />
</p>

Run `worklog init` inside any project directory. It sets up your local database (`~/.worklog/log.db`), removes any legacy WorkLog Git hook blocks, and automatically wires **Claude Code**, **Cursor**, **GitHub Copilot** (VS Code & CLI), **Gemini CLI**, and **Antigravity** without overwriting existing configs.

---

## Zero-Prompt Cross-Agent Handoffs

Switch between Claude Code, Cursor, Copilot, or your terminal without re-explaining what you were doing.

<p align="center">
  <img src="assets/demo-mcp.gif" alt="Cross-agent handoff across Claude Code, terminal (wl), and Cursor IDE via WorkLog MCP" width="700" />
</p>

- **Agents log context via MCP with explicit `threadId`** — every `log_checkpoint` call targets a specific thread (`start_thread` / `read_logs` / `get_handoff`), so parallel terminals or agents sharing a repo never contaminate each other's thread.
- **Secrets scrubbed locally** — tokens, keys, URLs with credentials, private IPs, and emails are redacted before writing.
- **Fresh sessions resume instantly** — new chats pull a deterministic `<500`-token handoff (`get_handoff` / `wl handoff`) on startup, with zero copy-pasting.

---

## Live Status & Standup Briefings

Run `wl` (shortcut for `wl status`) to see where everything stands right now across every repository and agent you touched, or `wl daily` before standup for recently completed work, active progress, and all open blockers:

<p align="center">
  <img src="assets/demo-daily.gif" alt="WorkLog live status and morning briefing across multiple repositories" width="700" />
</p>

In `wl` / `wl status`, blockers sort to the top, tasks untouched for more than 3 days are flagged `[STALE]`, and every open thread keeps its latest `Next:` step visible. In `wl daily`, completed and active work automatically starts from your last active day (so Mondays still include Friday) alongside every open blocker.

---

## Everyday Commands

| Command | What it does |
| :--- | :--- |
| `wl` / `wl status` | Live view across all repos (blocked first, stale flagged, `Next:` visible) |
| `wl daily` | Standup briefing: done since last active day, active in-progress, and all open blockers |
| `wl start "Stripe webhook retry" --next "Add backoff"` | Start a new task thread (prints its full thread ID) and set it active |
| `wl "Switched to deterministic idempotency keys"` | Log a quick note without overwriting your `Next:` step (pass `-t <id>` in parallel sessions) |
| `worklog add "Blocked on staging secret" --status blocked --next "Rotate key"` | Record a blocker and update the next step |
| `wl handoff` | Print a copy-ready `<500`-token Markdown summary for any agent |
| `wl use [query]` | List open threads or switch the active task in this repo |
| `wl done "Shipped retry backoff"` | Mark the active task complete (or `--thread <id>` for a specific thread) |
| `wl recap --week` | Summarize completed and active work over the last 7 days |
| `wl sync [--push-only \| --pull-only] [--json]` | Optional cross-device sync with a self-hosted `worklog-sync` server |

Run `worklog <command> --help` for full flags (including `--json` / `--jsonl` output).

---

## Privacy & Local-First

- **100% local, zero LLMs:** WorkLog never imports an LLM SDK or calls a model API. Everything is stored locally in `~/.worklog/log.db`.
- **Always-on secret redaction:** API keys, bearer tokens, private keys, credentials in URLs, private IPs, internal hostnames, and emails are redacted locally before anything is written.
- **Transparent opt-out telemetry:** Anonymous usage counts only (command name, CLI version, OS, arch, Node version, plus fixed-list enums: the MCP client's agent type, which WorkLog MCP tool was used at most once per session, and which agents `init` set up). Never repo names, paths, branches, notes, raw client names, or user IDs; `worklog mcp` sends its events silently with zero `stdout`/`stderr` output. Automatically disabled in CI (`CI` / `GITHUB_ACTIONS`); opt out anytime with `worklog telemetry off` or `DO_NOT_TRACK=1`.

### Update Checks

At most once every 24 hours, interactive CLI runs and `worklog mcp` sessions may check
`https://registry.npmjs.org/@worklog-sh/worklog/latest` in a detached background process:

- **Zero WorkLog telemetry sent:** Only a plain GET request—no repo names, project names, paths, or usage data.
- **How updates appear:**
  - Interactive CLI: one line on `stderr` at most once every 24 hours per newer version (never on piped/non-TTY runs).
  - MCP (`worklog mcp`): one optional `updateAvailable` metadata object per release on the first eligible tool call (`read_logs`, `start_thread`, `switch_thread`, or `get_handoff`; on `get_handoff` it is a separate content block so the handoff text stays untouched), with `0` bytes written to `stderr`.
- **Opt out anytime:** Set `NO_UPDATE_NOTIFIER=1`, `DO_NOT_TRACK=1`, `"updateCheckEnabled": false` (disables both), or `"mcpUpdateNotice": false` (MCP only) in `~/.worklogrc`.

---

## Manual Setup & Configuration

<details>
<summary><strong>Manual MCP config, other agents, legacy hook cleanup, and ~/.worklogrc options</strong></summary>

### Other Agents (Windsurf, Cline, Codex, Aider)

Run `worklog init --prompt` to print a self-contained setup prompt you can paste directly into any agent.

### Manual MCP Server Configuration

Standard MCP clients (`mcpServers`):

```json
{
  "mcpServers": {
    "worklog": {
      "command": "worklog",
      "args": ["mcp"]
    }
  }
}
```

VS Code Copilot (`User/mcp.json` or `.vscode/mcp.json`):

```json
{
  "servers": {
    "worklog": {
      "type": "stdio",
      "command": "worklog",
      "args": ["mcp"]
    }
  }
}
```

GitHub Copilot CLI (`~/.copilot/mcp-config.json`):

```json
{
  "mcpServers": {
    "worklog": {
      "type": "local",
      "command": "worklog",
      "args": ["mcp"],
      "tools": ["*"]
    }
  }
}
```

Exposed MCP tools: `log_checkpoint` (requires explicit `threadId`), `start_thread` (optional `setActive`), `switch_thread`, `read_logs`, and `get_handoff`.

### Legacy Git Hooks & Shared Repos (`core.hooksPath`)

WorkLog no longer installs Git hooks. Re-running `worklog init` automatically removes legacy WorkLog marker blocks from `.git/hooks/{post-commit,post-merge,post-checkout}` while preserving any custom user script content. If `core.hooksPath` points to a Git-tracked directory (such as `.husky/`), `worklog init` leaves tracked files untouched and prints a warning to remove any old WorkLog block manually if present.

### Configuration (`~/.worklogrc` & Env Vars)

| `~/.worklogrc` key | Env var | Default |
| :--- | :--- | :--- |
| `dbPath` | `WORKLOG_DB_PATH` | `~/.worklog/log.db` |
| `defaultProject` | `WORKLOG_DEFAULT_PROJECT` | Inferred from Git root / folder |
| `archiveAfterDays` | `WORKLOG_ARCHIVE_AFTER_DAYS` | `14` |
| `telemetryEnabled` | `WORKLOG_TELEMETRY` | `true` (`DO_NOT_TRACK=1` / `CI` / `GITHUB_ACTIONS` disable) |
| `updateCheckEnabled` | `NO_UPDATE_NOTIFIER` / `WORKLOG_NO_UPDATE_NOTIFIER` | `true` (`DO_NOT_TRACK=1` / `CI` disable) |
| `mcpUpdateNotice` | — | `true` (disables MCP update hint & startup check when `false`) |
| `starPromptEnabled` | `WORKLOG_NO_STAR_PROMPT` | `true` (one-time GitHub star note after 5 active days; `DO_NOT_TRACK=1` / `CI` disable) |
| `syncUrl` | `WORKLOG_SYNC_URL` | *(unset)* (optional `worklog-sync` server URL) |
| `syncToken` | `WORKLOG_SYNC_TOKEN` | *(unset)* (optional bearer token; prefer env var or `chmod 600 ~/.worklogrc`) |
| `autoSync` | `WORKLOG_AUTO_SYNC` | `true` (background push on writes & 5m pull when sync is configured) |

</details>

---

## Open Source, Cloud & Contributing

WorkLog's local CLI, SQLite storage, and MCP server are **free and open-source (Apache-2.0)**. Use `worklog sync` to sync with a `worklog-sync` server today, and run `worklog cloud` to check sync status or join the managed Cloud & Team waitlist.

- **Registries & directories:** [npm](https://www.npmjs.com/package/@worklog-sh/worklog) · [Official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.worklog-sh/worklog) (`io.github.worklog-sh/worklog`) · [Glama](https://glama.ai/mcp/servers/worklog-sh/worklog) (browse tools or test in MCP Inspector) · [mcpservers.org](https://mcpservers.org/servers/worklog-sh/worklog) · [TensorBlock](https://www.tensorblock.co/mcp/servers/github-worklog-sh-worklog-72b8a9b0)
- **Bugs & feature requests:** `worklog feedback --bug` or `worklog feedback --feature`
- **Discussions:** [GitHub Discussions](https://github.com/worklog-sh/worklog/discussions)
- **Contributing:** Run `npm install && npm test`. Architecture notes and folder rules live in [AGENTS.md](AGENTS.md), [CODE_STANDARDS.md](CODE_STANDARDS.md), and the folder READMEs under `src/`, `tests/`, `templates/`, `assets/`, and `.github/`.

Licensed under the [Apache License 2.0](LICENSE).
