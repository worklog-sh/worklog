---
name: worklog
description: Use WorkLog MCP tools or CLI to load prior context at session start and record high-signal decisions, blockers, handoffs, and completions on an explicit task thread.
---

# WorkLog Agent Playbook

WorkLog is a local, deterministic context memory layer for developers and coding agents. Each thread represents a single logical task or user story, decoupled from Git branches. Always track your task's exact `threadId` so concurrent sessions in the same repo never contaminate each other's thread.

> **MCP first, CLI fallback:** When the `worklog` MCP server tools (`get_handoff`, `read_logs`, `start_thread`, `switch_thread`, `log_checkpoint`) are available, prefer them over shell commands to avoid unnecessary terminal prompts. Otherwise, run the equivalent `worklog` / `wl` CLI commands below.
>
> **Shell-agent output safety (non-MCP):** Pass `--json` or `--jsonl` whenever parsing CLI output programmatically, and set `NO_COLOR=1` if your tool runner allocates a pseudo-terminal (PTY).

## 1. Session Start (Load Context & Capture `threadId`)

Before asking the user to repeat context or scanning chat history, pull compact state from WorkLog and record the `threadId` for your task:

- **MCP:** Call `get_handoff` or `read_logs` with `active: true` to discover existing open threads and their exact `threadId`.
- **CLI:**

```sh
worklog handoff
# Or for machine-readable active threads across projects (includes thread IDs):
worklog read --active --jsonl
```

Use `wl` / `worklog status` for a live view of open, blocked, and stale threads, and `worklog daily` for a standup briefing (recently completed, in-progress, and all blockers).

## 2. Explicit Task Transitions & Completion

Create, switch, or complete threads **only** when the user intentionally starts, switches, or finishes a logical task or user story:

- **MCP:**
  - New task: `start_thread({ title, nextStep?, setActive? })` — save the returned `threadId` for the rest of the session (pass `setActive: false` in concurrent sessions to avoid moving another session's active pointer).
  - Switch CLI default pointer: `switch_thread({ query? })`.
  - Finish task or branch merge: `log_checkpoint({ threadId, summary, status: "completed", type: "completed" })` on that exact `threadId`.
- **CLI:**

```sh
wl start "<short task title>"                  # Create a task thread (note its thread ID)
wl use "<title or id>"                         # Switch active thread to an existing task
wl done "<final summary>" --thread <id>        # Complete that exact thread and clear next_step
```

**Thread lifecycle (stay vs. start new):**
- **Stay on the same `threadId`** (never call `start_thread` / `switch_thread` or `wl start` / `wl use`) when running `git checkout`, resolving merge conflicts, switching branches, or handling **CI fixes, retries, or replacement PRs** for the same open task.
- **Start a new thread** (`start_thread` / `wl start`) when starting an **unrelated deliverable/task**, or when starting a **follow-up or hotfix after** the previous thread was marked `completed`.
- **Mark finished work `completed`** (`log_checkpoint({ threadId, summary, status: "completed", type: "completed" })` or `wl done`) as soon as the task or PR is done so later work does not keep logging onto a finished thread.

## 3. Semantic Checkpointing (Always Pass `threadId`)

`log_checkpoint` requires an explicit `threadId` on every call; when using the CLI in parallel sessions, pass `--thread <id>` (`-t <id>`):

- **MCP:** `log_checkpoint({ threadId, summary, status, type, nextStep? })` (`status`: `in_progress` | `blocked` | `completed`; `type`: `progress` | `decision` | `blocked` | `handoff` | `completed`).
- **CLI:**

```sh
worklog add "<concise summary>" --thread <id> --status in_progress --next "<exact next step>"
worklog add "<what is blocked and why>" --thread <id> --status blocked --next "<unblock action>"
worklog add "<final outcome>" --thread <id> --status completed
```

- Quick notes without `nextStep` / `--next` preserve the thread's sticky `next_step` until superseded or completed.
- **Disproven plan or user-decision blocker:** Whenever the current plan is **disproven, abandoned, or requires a user decision to proceed**, log a checkpoint with `status: "blocked"` (`log_checkpoint({ threadId, summary, status: "blocked", type: "blocked", nextStep })` or `worklog add "<what failed>" --thread <id> --status blocked --next "<open question or proposed next direction>"`) **before** asking the user how to proceed—recording what failed in `summary` and the open question or proposed next direction in `next_step`. Keep this scoped to real plan pivots or blockers, not minor implementation details you resolve on your own.
- Never include secrets, tokens, passwords, or private credentials in summaries or next steps.

## 4. What to Log (Do / Don't)

| DO log | DO NOT log |
| :--- | :--- |
| **Task intent** when starting or reframing work | **Routine file edits** or minor refactors |
| **Why** a technical or architectural decision was made | **Noisy commit-by-commit logs** without context |
| **Active blockers & disproven plans** (`status: "blocked"` before asking) | **Play-by-play narration** of every tool call or test run |
| **Task / merge completion** (`status: "completed"`) | **Duplicate summaries** that repeat the previous checkpoint |
| **Exact `next_step`** before ending a session or handing off | **Secrets, tokens, or credentials** |

## 5. Session End / Handoff

Before finishing a turn that pauses or hands off work, log one crisp checkpoint on your `threadId` with a concrete `nextStep` / `--next` so the next agent or human can resume immediately (use `status: "blocked", type: "blocked"` / `--status blocked` instead of `in_progress` if you are pausing for a user decision after a disproven or blocked plan):

- **MCP:** `log_checkpoint({ threadId, summary: "<what was completed + key decision>", status: "in_progress", type: "handoff", nextStep: "<exact file, command, or open question>" })`
- **CLI:**

```sh
worklog add "<what was completed + key decision>" --thread <id> --status in_progress --next "<exact file, command, or open question>"
```
