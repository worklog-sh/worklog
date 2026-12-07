---
name: worklog-domain
description: Use when working on WorkLog's data model, storage, core services, CLI commands, Git hooks, or MCP server. Describes the Thread/Checkpoint model, status transitions, capture strategy, and the Phase 1 CLI command surface.
---

# WorkLog Domain Reference

The code in `src/storage/types.ts` is the source of truth. This file explains intent.

## Data model

Avoid flat append-only rows that leave stale `in_progress` entries behind. WorkLog uses two entities.

### `Thread` (a task, branch, or workstream)

| Field | Type | Notes |
| :--- | :--- | :--- |
| `id` | `string` (ULID/UUID) | Primary key |
| `project` | `string` | Normalized repo/project name (prevents drift like `worklog` vs `worklog-mvp`) |
| `title` | `string` | Short human-readable description |
| `status` | `enum` | `active` \| `blocked` \| `paused` \| `finished` \| `archived` |
| `branch` | `string?` | Optional Git branch association |
| `createdAt` | `ISO8601` | Creation timestamp |
| `updatedAt` | `ISO8601` | Updated on every new checkpoint |

### `Checkpoint` (an event appended to a thread)

| Field | Type | Notes |
| :--- | :--- | :--- |
| `id` | `string` (ULID/UUID) | Primary key |
| `threadId` | `string` | Foreign key → `Thread.id` |
| `source` | `enum` | `git` \| `agent` \| `manual` |
| `type` | `enum` | `start` \| `progress` \| `blocked` \| `decision` \| `handoff` \| `finished` |
| `summary` | `string` | Concise, redacted description of what happened |
| `nextStep` | `string?` | Explicit next action for a human or agent handoff |
| `createdAt` | `ISO8601` | Event timestamp |

- **State mutation:** appending a `blocked` or `finished` checkpoint updates the parent thread's `status` and `updatedAt`.
- **Auto-archiving:** `finished` threads older than 7–14 days move deterministically to `archived`, so active queries stay fast.

## Capture strategy

Do not rely only on agent instructions (`SKILL.md`) to log everything.

- **Deterministic (passive):** Git hooks (`post-commit`, `post-checkout`) log branch and commit movement. Hooks must finish in under 200 ms and always `exit 0`, so they never block or break Git.
- **Semantic (user's agent and manual):**
  - The **MCP server (stdio)** is the main interface for the user's agent to read context and write high-value checkpoints (`decision`, `blocked`, `handoff`).
  - The **`SKILL.md` template** shipped to users stays under 150 lines. It tells the agent to log only intent, blockers, and handoffs, and to write briefings from WorkLog's deterministic output.
  - **Manual shorthand:** `wl "<message>"` for non-code work (docs, slides, meetings).

## CLI command surface (Phase 1, all deterministic)

| Command | Purpose |
| :--- | :--- |
| `worklog init` | Idempotent onboarding in under 2 minutes. Detects Git, Cursor, Claude Code, Copilot, and Gemini; wires hooks, MCP config, and `SKILL.md`. |
| `worklog log` / `wl "<msg>"` | Quick manual checkpoint. |
| `worklog read` | Filtered, token-efficient reads (`--active`, `--project <name>`, `--limit <n>`, `--format md\|jsonl`). |
| `worklog daily` | Morning briefing grouping `active`, `blocked`, and `[STALE]` threads (no update in over 3 days). |
| `worklog handoff` | Compact Markdown (under 500 tokens) from the thread's status, latest `summary`, `nextStep`, and last N checkpoints. |
| `worklog recap --week` | Markdown/JSONL list of the last 7 days of checkpoints, grouped by project, then completed vs. open. |
| `worklog telemetry [on\|off]` | Toggle anonymous usage telemetry. |
| `worklog feedback` | Open a pre-filled GitHub issue URL. |
| `worklog cloud` | Show Phase 2 team sync info and the waitlist link. |
