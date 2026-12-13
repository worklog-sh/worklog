# WorkLog

[![Node.js >=22.14.0](https://img.shields.io/badge/node-%3E%3D22.14.0-339933)](package.json)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Zero LLM · Local-First](https://img.shields.io/badge/AI%20calls-0%20(BYOA)-111111)](#bring-your-own-agent-byoa)

**Shared, local-first context memory for you and your AI coding agents—think `git status` across all your projects, plus instant `<500`-token context handoffs.**

Jira and Linear are too heavy for hour-to-hour engineering state. AI chat histories vanish the moment you start a new session or switch tools. Static `CLAUDE.md` and `AGENTS.md` files go stale fast.

WorkLog sits right in the middle: a fast, deterministic local log (`~/.worklog/log.db`) of what is **active**, **blocked**, and **next** across every repo, terminal, and coding agent you use.

```text
You (wl / worklog)  ─┐
Git hooks (passive) ─┼─▶ WorkLog Core (threads, local redactor, views) ─▶ SQLite (~/.worklog/log.db, WAL)
AI agents (MCP/CLI) ─┘
```

---

## The Idea

### Bring Your Own Agent (BYOA)

**100% deterministic. Zero LLM calls. Zero API keys. Zero extra token bills inside WorkLog.**

WorkLog never imports an LLM SDK or calls a model API. It captures, redacts, stores, and formats structured task state locally in SQLite (WAL mode, `<50ms` writes) so whatever agent you already pay for—Cursor, Claude Code, GitHub Copilot, Gemini CLI, or your next tool—starts every session with crisp ground truth instead of re-reading old chat transcripts.

### How WorkLog Thinks

WorkLog uses a simple **2-level Thread + Checkpoint** model designed around how engineers actually work:

- **Threads = tasks, not Git branches.** Each project keeps **one active thread** representing one logical task or user story. Hopping branches (`git checkout`) to pull fixes, rebase, or resolve merge conflicts never splits your thread—the current branch is recorded as optional metadata on each checkpoint.
- **Passive first, semantic second.** Local Git hooks (`post-commit` and `post-merge`) quietly log commits and clean merges in the background (`<200ms`, always `exit 0`). You and your agents add the high-signal layer Git can't see: *why* a decision was made, *what* is blocked, and *what* comes next.
- **Sticky `next_step`.** Passive Git commits and quick manual notes without `--next` write `next_step: null` and never overwrite your active `next_step`. It stays pinned on the thread until you supersede it with a newer `--next` or finish the task with `wl done`.

---

## See It in Action

Start a task, capture a decision or blocker, commit as usual, and pull state anytime:

```sh
wl start "Stripe webhook retry" --next "Add exponential backoff with jitter"
wl "Switched to deterministic idempotency keys per event ID"
git commit -m "Add idempotency key check on retry handler"   # captured passively by post-commit hook
```

**Morning briefing across every repo (`wl daily`)** — blockers first, threads idle `>72h` flagged `[STALE]`:

<p align="center">
  <img src="assets/demo-daily.gif" alt="WorkLog morning briefing across multiple repositories using wl daily" width="700" />
</p>

```markdown
# Daily briefing · 2026-04-12 · 1 blocked · 1 in progress · 0 stale
## billing-service
- * [BLOCKED] Staging webhook secret rotation (c9d0e1f2) · ops/rotate-secrets · updated 2026-04-11 18:40Z (15h)
  Summary: Waiting on staging signing secret from ops
  Next: Ping ops for staging secret, then re-run webhook replay test
## payments-api
- * [IN PROGRESS] Stripe webhook retry (a1b2c3d4) · fix/webhook-backoff · updated 2026-04-12 09:42Z (<1h)
  Summary: Committed: Add idempotency key check on retry handler (9f3a1c2)
  Next: Add exponential backoff with jitter
```

**Instant `<500`-token agent handoff (`wl handoff` & MCP)** — autonomous cross-agent context handoff across Claude Code, passive Git hooks, and Cursor with zero copy-pasting:

<p align="center">
  <img src="assets/demo-mcp.gif" alt="Autonomous cross-agent handoff from Claude Code to Git post-commit hook to Cursor IDE via WorkLog MCP" width="700" />
</p>

```markdown
## WorkLog handoff: Stripe webhook retry
- Thread: a1b2c3d4-5678-49ab-9cde-f01234567890
- Project: payments-api
- Status: in_progress [active] · updated 2026-04-12 09:42Z (<1h)
- Branch: fix/webhook-backoff
### Latest summary
Committed: Add idempotency key check on retry handler (9f3a1c2)
### Next step
Add exponential backoff with jitter
### Recent checkpoints (newest first)
- 2026-04-12 09:15Z · progress · Switched to deterministic idempotency keys per event ID
- 2026-04-12 08:50Z · start · Started: Stripe webhook retry
Resume from the next step above; confirm it with the user before large changes.
```

---

## Setup (<2 Minutes)

### Requirements

- **Node.js `>=22.14.0`**

### 1. Install

```sh
# Recommended: install globally (provides both `worklog` and the `wl` shorthand)
npm install -g @worklog-sh/worklog

# Or run one-command setup directly via npx
npx @worklog-sh/worklog init
```

### 2. Wire Your Environment (`worklog init`)

Run `worklog init` from inside any Git repository. It detects your repo and installed AI tools, shows a plan, asks for confirmation in interactive terminals, and wires everything idempotently without overwriting your existing configs:

<p align="center">
  <img src="assets/demo-init.gif" alt="One-command WorkLog setup wiring SQLite, Git hooks, MCP servers, and agent skills" width="700" />
</p>

```sh
worklog init
```

Useful setup flags:

```sh
worklog init --dry-run        # Preview every file that would be created or updated
worklog init --yes            # Non-interactive setup (accept detected defaults)
worklog init --skip-hooks     # Skip Git hooks (also: --skip-mcp, --skip-skills)
worklog init --prompt         # Print a copy-paste setup prompt for custom/other agents
```

Example output:

```text
WorkLog init
  [wired]              Config (~/.worklogrc)
  [wired]              Database (~/.worklog/log.db)
  [wired]              Git hook post-commit (.git/hooks/post-commit)
  [wired]              Git hook post-merge (.git/hooks/post-merge)
  [wired]              Cursor MCP (~/.cursor/mcp.json)
  [wired]              Claude Code MCP (~/.claude.json)
  [wired]              VS Code Copilot MCP (~/Library/Application Support/Code/User/mcp.json)
  [wired]              Copilot CLI MCP (~/.copilot/mcp-config.json)
  [wired]              Copilot CLI skill (~/.copilot/skills/worklog/SKILL.md)
  [wired]              Copilot instructions (.github/copilot-instructions.md)
  [wired]              Cursor rule (.cursor/rules/worklog.mdc)

Next steps:
  wl start "my task"   # start a task thread
  wl daily             # morning briefing  |  wl handoff  # agent handoff
  wl init --prompt     # copy-paste setup prompt for other/unsupported agents
```

### What `worklog init` Configures

| Integration | Target | How it is wired |
| :--- | :--- | :--- |
| **Config & Storage** | `~/.worklogrc`, `~/.worklog/log.db` | Creates default config if missing and initializes SQLite in WAL mode |
| **Git Hooks** | `.git/hooks/post-commit`, `.git/hooks/post-merge` | Appends delimited marker blocks (preserves existing hooks; `post-checkout` is intentionally not installed) |
| **Cursor** | `~/.cursor/mcp.json` & `.cursor/rules/worklog.mdc` | Merges the `"worklog"` MCP entry and adds the WorkLog rule with `alwaysApply: true` |
| **Claude Code** | `~/.claude.json` | Merges the `"worklog"` MCP server entry without touching existing servers |
| **GitHub Copilot CLI** | `~/.copilot/mcp-config.json` & `~/.copilot/skills/worklog/SKILL.md` (honours `COPILOT_HOME`) | Merges the `"worklog"` MCP entry (`type: "local"`, `tools: ["*"]`) and creates a standalone WorkLog skill; an existing skill without WorkLog markers is left untouched with a warning |
| **GitHub Copilot (VS Code)** | User `mcp.json` (`Code` / `Code - Insiders`) & `.github/copilot-instructions.md` | Detects installed Copilot extensions (Stable & Insiders), merges `"worklog"` under `"servers"` (`type: "stdio"`), and upserts the `<150`-line [SKILL.md](templates/skills/SKILL.md) playbook inside HTML comment markers |
| **Gemini CLI** | `GEMINI.md` or `~/.gemini/GEMINI.md` | Upserts the [SKILL.md](templates/skills/SKILL.md) playbook inside HTML comment markers |

Run `worklog init` again in each additional repo where you want passive Git hooks and repo-level agent instructions—global config, DB, and user-level MCP files are reported as `[already configured]` and left untouched.

### Manual & Custom Setup

#### Any Other Agent (Windsurf, Cline, Codex, Aider, Custom Agents)

Run `worklog init --prompt` to generate a self-contained setup prompt (with the exact MCP config, Git hook snippet, and [SKILL.md](templates/skills/SKILL.md) playbook) that you can paste directly into your agent.

#### Manual MCP Configuration

Merge `"worklog"` into your MCP client's `mcpServers` object:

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

If you did not install globally, use `"command": "npx"` with `"args": ["-y", "@worklog-sh/worklog", "mcp"]`.

For **VS Code Copilot** (`User/mcp.json` or workspace `.vscode/mcp.json`), use `"servers"` with `"type": "stdio"`:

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

For **GitHub Copilot CLI** (`~/.copilot/mcp-config.json`), include `"type": "local"` and `"tools": ["*"]`:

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

#### Repos Using Husky or a Tracked `core.hooksPath`

If `core.hooksPath` points to a Git-tracked directory (such as `.husky/`), `worklog init` skips hooks automatically so it never dirties `git status`. Add this non-blocking line to your `post-commit` and `post-merge` hooks manually:

```sh
worklog add "$(git log -1 --pretty=%s)" --source git --branch "$(git rev-parse --abbrev-ref HEAD)" >/dev/null 2>&1 || true
```

To temporarily bypass passive hooks for a single Git command, set `WORKLOG_SKIP_HOOKS=1`.

### 3. Verify Your Setup

```sh
wl start "Try WorkLog" --next "Run my first handoff"
wl daily
wl handoff
wl done "Verified local setup"
```

---

## Daily Workflow

```sh
# Start a logical task thread (becomes the active thread for this repo)
wl start "OAuth token refresh" --next "Handle 401 retry race"

# Log a 3-second note on the active thread (preserves sticky next_step)
wl "Confirmed refresh endpoint rejects parallel calls"

# Mark blocked or update the next step
worklog add "Waiting on staging OAuth client" --status blocked --next "Ping infra for client ID"

# Switch between parallel tasks or finish the active one
wl use                        # List open threads in this project (* = active)
wl use "oauth"                # Switch active thread by title substring or ID prefix
wl done "Shipped single-flight refresh lock"

# Pull context for yourself or a fresh AI agent session
wl daily                      # Morning briefing across all repos
wl handoff                    # Copy-ready <500-token Markdown block
wl recap --week               # Completed and active work over the last 7 days (or --days <n>)
```

Tip: if a quick note starts with a command name or a dash, use `--`: `wl -- "read the retry docs"`.

---

## CLI & MCP Reference

### CLI Commands

| Command | Purpose |
| :--- | :--- |
| `worklog init` | Auto-wire config, DB, Git hooks, MCP, and `SKILL.md` (`-y`/`--yes`, `--dry-run`, `--prompt`, `--skip-hooks`, `--skip-mcp`, `--skip-skills`, `--json`) |
| `wl "<note>"` / `worklog add "<note>"` | Append a checkpoint to the active thread (`-p`/`--project`, `-s`/`--status`, `-n`/`--next`, `-t`/`--thread`, `-b`/`--branch`, `--source`) |
| `wl start "<title>"` | Create a new `in_progress` task thread and set it active (`-p`/`--project`, `-n`/`--note`, `--next`, `-b`/`--branch`) |
| `wl use [<query>]` | List open threads or switch the active thread by ID prefix or title substring (`-p`/`--project`) |
| `wl done ["<note>"]` | Complete the active thread, clear `next_step`, and clear the active pointer (`-p`/`--project`, `-b`/`--branch`) |
| `wl read` | List threads with filters (`--active`, `-s`/`--status`, `-p`/`--project`, `--limit`, `--include-archived`, `--json`, `--jsonl`) |
| `wl daily` | Cross-repo morning briefing sorted with blockers first and stale threads (`>72h`) flagged `[STALE]` (`-p`/`--project`, `--json`) |
| `wl handoff` | Deterministic `<500`-token Markdown context handoff (`-t`/`--thread`, `-p`/`--project`, `--limit`, `--json`) |
| `wl recap` | Time-window summary of completed and active work (`--week`, `--days <n>`, `-p`/`--project`, `--json`, `--jsonl`) |
| `worklog mcp` | Run the local MCP server over stdio (`--db <path>`) |
| `worklog telemetry <on\|off\|status>` | Inspect or toggle anonymous CLI command telemetry |
| `worklog feedback` | Open a pre-filled GitHub issue URL (`--title`, `--bug`, `--feature`, `--no-open`) |
| `worklog cloud` | View upcoming Phase 2 WorkLog Cloud & Team waitlist details (`--open`, `--json`) |

All data commands also accept `--db <path>` for one-off database overrides. Run `worklog <command> --help` for full flag details.

### MCP Server Tools (`worklog mcp`)

Runs over stdio (JSON-RPC 2.0, zero stdout noise) and exposes five deterministic tools:

| Tool | Purpose |
| :--- | :--- |
| `log_checkpoint` | Record a milestone, decision, blocker, handoff, or completion on the active (or specified) thread |
| `start_thread` | Start and activate a new task thread for a distinct user story |
| `switch_thread` | List open threads for a project or switch the active thread by ID prefix or title substring |
| `read_logs` | Query active, blocked, or recent threads across projects (`markdown` or `json`) |
| `get_handoff` | Generate a compact `<500`-token resumption summary for the active or target thread |

---

## Configuration

Precedence (highest to lowest): **CLI flags** > **`WORKLOG_*` env vars** > **`~/.worklogrc` (JSON)** > **defaults**.

| `~/.worklogrc` key | Environment variable | Default |
| :--- | :--- | :--- |
| `dbPath` | `WORKLOG_DB_PATH` | `~/.worklog/log.db` |
| `defaultProject` | `WORKLOG_DEFAULT_PROJECT` | none (inferred from Git remote/root, then folder name) |
| `archiveAfterDays` | `WORKLOG_ARCHIVE_AFTER_DAYS` | `14` (completed threads older than this auto-archive) |
| `telemetryEnabled` | `WORKLOG_TELEMETRY` | `true` (`DO_NOT_TRACK=1` or `WORKLOG_NO_TELEMETRY=1` disables) |
| `redact` | none | `true` (always on; cannot be set to `false`) |

Set `WORKLOG_CONFIG` to point to a custom JSON config file instead of `~/.worklogrc`.

Example `~/.worklogrc`:

```json
{
  "archiveAfterDays": 14,
  "telemetryEnabled": true,
  "redact": true
}
```

---

## Security, Local Redaction & Privacy

### Always-On Local Redaction

Before any thread title, checkpoint summary, or `next_step` is written to SQLite, WorkLog runs a deterministic local redactor (`src/core/redaction/`) that replaces secrets and sensitive infrastructure details with typed markers:

```text
Input:  "Tested staging against https://admin:s3cr3t@10.0.4.12 using sk-ant-..."
Stored: "Tested staging against https://[REDACTED:URL_CREDENTIALS]@[REDACTED:PRIVATE_IP] using [REDACTED:ANTHROPIC_KEY]"
```

Covered categories:

- **Credentials & tokens:** PEM private keys, URL basic auth credentials, `Authorization: Bearer` tokens, JWTs, AWS access & secret keys, Anthropic (`sk-ant-...`), OpenAI (`sk-...`), GitHub (`gh*_`, `github_pat_`), Stripe (`sk_live_`/`sk_test_`/`rk_live_`/`rk_test_`), Slack (`xox*`), Google API/OAuth keys, and generic `password=` / `token=` / `secret=` assignments.
- **Internal infrastructure & PII:** RFC1918 private IPv4 addresses (`10.x`, `172.16-31.x`, `192.168.x`), internal corporate URLs and hostnames (`.internal`, `.corp`, `.local`, `.lan`, `.intranet`, `.priv`), and email addresses.

### Telemetry Transparency

WorkLog collects anonymous CLI command counts to understand which commands are used across OSes and Node versions. On your first CLI run, WorkLog prints a one-time notice to `stderr` only (never `stdout`). Telemetry is **fire-and-forget** with a `<500ms` timeout, never fails a command, and is completely suppressed on `worklog mcp`.

**Exact payload sent (strictly allowlisted 6 fields):**

```json
{
  "event": "cli_command",
  "command": "daily",
  "cliVersion": "0.1.0",
  "os": "darwin",
  "arch": "arm64",
  "nodeVersion": "v22.15.0"
}
```

**Never collected:** repository names, project names, file paths, checkpoint summaries, `next_step` text, Git branches or commit messages, CLI flags or arguments, persistent user/machine IDs, or IP addresses.

**Opt out anytime** (all three disable telemetry completely):

```sh
worklog telemetry off          # persists telemetryEnabled: false in ~/.worklogrc
export DO_NOT_TRACK=1          # respected automatically
export WORKLOG_NO_TELEMETRY=1
```

Check your effective status anytime with `worklog telemetry status`.

---

## Open Source & WorkLog Cloud (Phase 2)

Phase 1—the local CLI, SQLite storage, Git hooks, local MCP server, and `SKILL.md` playbook—is and remains **100% free, open-source (Apache-2.0), and offline-first**.

Want cross-device sync, shared team memory across engineers' coding agents, or automated Slack/Linear/GitHub rollups? Check the Phase 2 waitlist:

```sh
worklog cloud          # view upcoming capabilities and waitlist link
worklog cloud --open   # open the waitlist page in your browser
```

---

## Development, Contributing & License

### Local Development

```sh
git clone https://github.com/worklog-sh/worklog.git
cd worklog
npm install
npm run typecheck
npm test
npm run build
```

### Repository Layout

- `src/` — TypeScript CLI, core domain/views/redaction/telemetry, Git hook installer, `init` wirers, stdio MCP server, and SQLite storage adapter
- `tests/` — end-to-end and integration test suites
- `templates/` — POSIX Git hook (`post-commit`, `post-merge`) and agent [SKILL.md](templates/skills/SKILL.md) templates
- `.github/` — CI workflows and repo agent skills

Every folder has a short, plain-language `README.md` describing its boundaries and rules. See [AGENTS.md](AGENTS.md) and [CODE_STANDARDS.md](CODE_STANDARDS.md) for engineering conventions.

### Feedback & License

- **Bugs & feature requests:** Run `worklog feedback --bug` or `worklog feedback --feature` (or add `--no-open` to print a pre-filled GitHub issue URL).
- **Questions & ideas:** [GitHub Discussions](https://github.com/worklog-sh/worklog/discussions).

Licensed under the [Apache License 2.0](LICENSE).
