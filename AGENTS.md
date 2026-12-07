# WorkLog — Project & Architecture Context (`AGENTS.md`)

> **Purpose of this file:** Give AI coding agents (Claude Code, Cursor, Copilot, Gemini, etc.) complete, unambiguous context on what WorkLog is, how it is architected, and the strict rules to follow when writing code.

---

## 1. Product Vision & Positioning

**WorkLog** is a **local-first, open-source context memory layer** for AI-native developers working across multiple repos, terminals, and AI agents.

* **The Wedge:** Sits *below* Jira/Linear (too heavy for daily flow) and *above* AI chat history (too fragmented). It keeps both the human and their AI agents synced on what is active, what is blocked, and what the next step is.
* **Strict BYOA ("Bring Your Own Agent") Model:** WorkLog is **100% deterministic and contains ZERO LLM calls**. It never requires model API keys, never runs hosted inference, and never pays AI token costs. All semantic reasoning, logging decisions, and natural-language summarization happen inside the **user's own AI agent** (Claude Code, Cursor, Copilot, Gemini, etc.) using their existing subscription.
* **Business Model (Open-Core):**
  * **Phase 1 (Current — Open Source, MIT/Apache 2.0):** Local CLI, SQLite storage, passive Git hooks, local MCP server, and agent skill templates.
  * **Phase 2 (Future — Paid Cloud/Team):** Cross-device sync, shared team memory, Slack/Linear rollups, and enterprise SSO/redaction.
* **Target User (Phase 1):** AI-native developers. Do **not** build non-developer features (web dashboards, browser extensions, Slack bots) in Phase 1.

---

## 2. Core Architecture

WorkLog is designed around **zero-friction local execution**, **zero-LLM determinism**, and **strict storage abstraction** so a cloud backend can be added later without rewriting the CLI or MCP server.

```text
┌───────────────────────────────────────────────────────────┐
│            User's Own Agent (Their Subscription)          │
│  Decides what to log; synthesizes briefings & recaps      │
└──────────────────────────────┬────────────────────────────┘
                               │ (MCP stdio / CLI)
                               ▼
┌───────────────────────────────────────────────────────────┐
│              WorkLog Capture & Pull (Zero LLM)            │
│  CLI (worklog / wl) │ MCP Server (stdio) │ Git Hooks      │
└──────────────────────────────┬────────────────────────────┘
                               │
                               ▼
┌───────────────────────────────────────────────────────────┐
│             Core Engine & Services (Deterministic)        │
│  • Thread & Checkpoint Manager                            │
│  • Deterministic Secret/PII Redactor (runs pre-write)     │
│  • Template Formatters (daily, handoff, recap, md/jsonl)  │
│  • Privacy-First Telemetry (fire-and-forget)              │
└──────────────────────────────┬────────────────────────────┘
                               │
                               ▼
┌───────────────────────────────────────────────────────────┐
│                 StorageAdapter Interface                  │
│  • Phase 1: SQLiteAdapter (~/.worklog/log.db, WAL mode)   │
│  • Phase 2: CloudAdapter (private repo, future)           │
└───────────────────────────────────────────────────────────┘
```

### Key Architectural Rules

1. **Zero-LLM Rule (Non-Negotiable):** WorkLog must **never** import an LLM SDK, call an AI API, or require an AI API key. Every CLI command and MCP tool must be 100% deterministic.
2. **Strict `StorageAdapter` Isolation:** CLI commands, Git hooks, and MCP tools must **never** import SQLite directly. All reads and writes go through the `StorageAdapter` interface.
3. **Concurrent-Safe Local Storage:** SQLite must run in **WAL mode** (`PRAGMA journal_mode = WAL;`) with busy timeouts so parallel AI agents and Git hooks never collide or corrupt data. Target write latency: `<50ms`.
4. **Config Isolation:** Store user settings in `~/.worklogrc` (or environment variables). Never hardcode tokens, URLs, or personal paths in repo files or `SKILL.md`.

### Code Style

* Prefer `const` arrow functions for named functions and helpers instead of `function` declarations, wherever practical.
* Keep class and object methods in method syntax; use function declarations when their hoisting behavior or another concrete language requirement makes them necessary.

---

## 3. Data Model

Avoid flat append-only rows that leave stale `in_progress` entries behind. Use a two-entity model:

### `Thread` (A task, branch, or workstream)

| Field | Type | Notes |
| :--- | :--- | :--- |
| `id` | `string` (ULID/UUID) | Primary key |
| `project` | `string` | Normalized repo/project name (prevents drift like `worklog` vs `worklog-mvp`) |
| `title` | `string` | Short human-readable description |
| `status` | `enum` | `active` \| `blocked` \| `paused` \| `finished` \| `archived` |
| `branch` | `string?` | Optional Git branch association |
| `created_at` | `ISO8601` | Creation timestamp |
| `updated_at` | `ISO8601` | Updated on every new checkpoint |

### `Checkpoint` (An event appended to a Thread)

| Field | Type | Notes |
| :--- | :--- | :--- |
| `id` | `string` (ULID/UUID) | Primary key |
| `thread_id` | `string` | Foreign key → `Thread.id` |
| `source` | `enum` | `git` \| `agent` \| `manual` |
| `type` | `enum` | `start` \| `progress` \| `blocked` \| `decision` \| `handoff` \| `finished` |
| `summary` | `string` | Concise, redacted description of what happened |
| `next_step` | `string?` | Explicit next action for human or agent handoff |
| `created_at` | `ISO8601` | Event timestamp |

* **State Mutation:** Appending a checkpoint of type `blocked` or `finished` automatically updates the parent `Thread.status` and `Thread.updated_at`.
* **Auto-Archiving:** Deterministically move `finished` threads older than 7–14 days to `archived` status so active queries stay fast and clean.

---

## 4. Capture Strategy: Deterministic vs. Semantic

Do not rely solely on LLM prompt instructions (`SKILL.md`) to log everything.

* **Deterministic Capture (Passive, Zero-Effort):**
  * Git hooks (`post-commit`, `post-checkout`) log baseline branch/commit movement automatically.
  * **Hard constraint:** Hooks must complete in `<200ms` and fail silently (`exit 0`) so they never block or break a developer's Git workflow.
* **Semantic Capture (User's Agent & Manual):**
  * **MCP Server (stdio):** Primary interface for the user's AI agent to read active context and write high-value checkpoints (`decision`, `blocked`, `handoff`).
  * **`SKILL.md` Template:** Kept concise (`<150` lines), instructing the user's agent to log *only* intent, blockers, and session handoffs, and to synthesize natural-language briefings/recaps from WorkLog's deterministic outputs when asked.
  * **3-Second Manual Shorthand:** `wl "<message>"` for non-code work (docs, slides, meetings).

---

## 5. CLI Command Surface (Phase 1 MVP — All Deterministic)

| Command | Purpose |
| :--- | :--- |
| `worklog init` | Idempotent `<2-minute` onboarding. Auto-detects Git, Cursor, Claude Code, Copilot, and Gemini; wires hooks, MCP config, and `SKILL.md`. |
| `worklog log` / `wl "<msg>"` | Quick manual checkpoint entry. |
| `worklog read` | Filtered, token-efficient reads (`--active`, `--project <name>`, `--limit <n>`, `--format md\|jsonl`). |
| `worklog daily` | Deterministic morning briefing: groups `active`, `blocked`, and `[STALE]` threads (no updates in >3 days). |
| `worklog handoff` | Deterministically renders a compact (`<500` tokens) Markdown template from the thread's current status, latest `summary`, `next_step`, and last N checkpoints. No LLM call. |
| `worklog recap --week` | Deterministically outputs a grouped Markdown/JSONL list of checkpoints from the last 7 days (by project → completed vs. open). Ready as-is for standups, or passed to the user's agent for narrative rewriting. |
| `worklog telemetry [on\|off]` | Toggles anonymous usage telemetry. |
| `worklog feedback` | Opens a pre-filled GitHub issue URL. |
| `worklog cloud` | Displays Phase 2 team sync info and waitlist link. |

---

## 6. Non-Negotiable Security & Privacy Rules

1. **Local Deterministic Redaction (Pre-Write):**
   * Every checkpoint summary and `next_step` must pass through a deterministic redactor *before* hitting `StorageAdapter.write()`.
   * Strip API keys, bearer tokens, private keys, AWS/GCP credentials, `.env` values, emails, and configurable custom regexes.
2. **Privacy-First Telemetry:**
   * Fire-and-forget with a short timeout (never blocks or throws).
   * **Allowed fields ONLY:** `command`, `cli_version`, `os`, `arch`, `node_version`.
   * **Forbidden fields:** Repo names, project names, file paths, summaries, Git metadata, flag values, IP addresses.
   * Must respect `DO_NOT_TRACK=1`, `WORKLOG_NO_TELEMETRY=1`, and `worklog telemetry off`.
   * Show a one-line disclosure on first run.

---

## 7. Out of Scope for Phase 1 (Do Not Build Yet)

To keep the MVP lean, BYOA, and shippable, agents must **not** introduce:

* Any LLM SDKs, AI API calls, prompt-chaining pipelines, or model API key management inside WorkLog.
* User authentication, OAuth flows, or billing/Stripe integration.
* Cloud databases, sync servers, or multi-tenant APIs.
* Web dashboards, Electron apps, or Slack/Linear integrations.
* Google Sheets or Apps Script dependencies (legacy prototype only).