---
name: worklog
description: Use WorkLog MCP tools or CLI to load prior context at session start and record high-signal decisions, blockers, and handoffs on the active task thread.
---

# WorkLog Agent Playbook

WorkLog is a local, deterministic context memory layer for developers and coding agents. Each project has **one active thread** representing a single task or user story, decoupled from Git branches. Passive `post-commit` and `post-merge` Git hooks already record commits and branch metadata automatically.

> **MCP first, CLI fallback:** When the `worklog` MCP server tools (`get_handoff`, `read_logs`, `start_thread`, `switch_thread`, `log_checkpoint`) are available, prefer them over shell commands to avoid unnecessary terminal prompts. Otherwise, run the equivalent `worklog` / `wl` CLI commands below.

## 1. Session Start (Load Context First)

Before asking the user to repeat context or scanning chat history, pull compact state from WorkLog:

- **MCP:** Call `get_handoff` (for the active thread) or `read_logs` with `active: true` (across projects).
- **CLI:**

```sh
worklog handoff
# Or for machine-readable active threads across projects:
worklog read --active --jsonl
```

Use `worklog daily` for a morning overview of open, blocked, and stale threads.

## 2. Explicit Task Transitions Only

Switch or create threads **only** when the user intentionally starts, switches, or finishes a logical task or user story:

- **MCP:** `start_thread({ title, nextStep? })`, `switch_thread({ query? })`, or `log_checkpoint({ summary, status: "completed", type: "completed" })`.
- **CLI:**

```sh
wl start "<short task title>"   # Create and activate a new task thread
wl use "<title or id>"          # Switch active thread to an existing task
wl done "<final summary>"       # Complete the active thread and clear next_step
```

**Branch-hop rule:** Never call `start_thread` / `switch_thread` (or `wl start` / `wl use`) when running `git checkout`, resolving merge conflicts, or switching branches for the same task. Keep appending to the current active thread.

## 3. Semantic Checkpointing

Record high-signal checkpoints with an explicit status and concrete next step:

- **MCP:** `log_checkpoint({ summary, status, type, nextStep? })` (`status`: `in_progress` | `blocked` | `completed`; `type`: `progress` | `decision` | `blocked` | `handoff` | `completed`).
- **CLI:**

```sh
worklog add "<concise summary>" --status in_progress --next "<exact next step>"
worklog add "<what is blocked and why>" --status blocked --next "<unblock action>"
worklog add "<final outcome>" --status completed
```

- Quick notes without `nextStep` / `--next` preserve the thread's sticky `next_step` until superseded or completed.
- Never include secrets, tokens, passwords, or private credentials in summaries or next steps.

## 4. What to Log (Do / Don't)

| DO log | DO NOT log |
| :--- | :--- |
| **Task intent** when starting or reframing work | **Routine file edits** or minor refactors |
| **Why** a technical or architectural decision was made | **Raw Git commits** (already captured by `post-commit`) |
| **Active blockers** with the exact error or dependency | **Play-by-play narration** of every tool call or test run |
| **Exact `next_step`** before ending a session or handing off | **Duplicate summaries** that repeat the previous checkpoint |

## 5. Session End / Handoff

Before finishing a turn that pauses or hands off work, log one crisp checkpoint with a concrete `nextStep` / `--next` so the next agent or human can resume immediately without re-reading the session:

- **MCP:** `log_checkpoint({ summary: "<what was completed + key decision>", status: "in_progress", type: "handoff", nextStep: "<exact file, command, or open question>" })`
- **CLI:**

```sh
worklog add "<what was completed + key decision>" --status in_progress --next "<exact file, command, or open question>"
```
