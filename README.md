# WorkLog

**Shared, local-first context memory for you and your AI coding agents—think `git status` across all your projects, plus instant `<500`-token context handoffs.**

Jira and Linear are too heavy for day-to-day agent state, while AI chat histories are fragmented across sessions and static `CLAUDE.md` files go stale fast. WorkLog sits right in the middle: a fast, deterministic local log of what is **active**, **blocked**, and **next** across every repo, terminal, and coding agent you use.

<!-- TODO: drop 30-second terminal + agent handoff recording at assets/demo.gif -->
![WorkLog Demo](assets/demo.gif)

---

## Bring Your Own Agent (BYOA)

**100% deterministic. Zero LLM calls. Zero API keys. Zero extra token bills inside WorkLog.**

WorkLog never calls an AI model or requires a model key. It captures, redacts, stores, and formats structured context locally in SQLite (`~/.worklog/log.db`, WAL mode) so whatever agent you already pay for—Cursor, Claude Code, GitHub Copilot, Gemini CLI, or your next tool—starts every session with crisp state instead of re-reading chat logs.

---

## Quickstart (<2 Minutes)

Requires **Node.js `>=22.14.0`**.

```sh
# Install globally (provides both `worklog` and the `wl` shorthand)
npm install -g @worklog-sh/worklog
worklog init

# Or run one-command setup without a global install
npx @worklog-sh/worklog init
```

`worklog init` detects Git and installed AI tools (Cursor, Claude Code, Copilot, Gemini CLI), creates `~/.worklogrc` and `~/.worklog/log.db`, installs non-blocking Git hooks, merges the local MCP server entry without overwriting existing servers, and injects the WorkLog `SKILL.md` playbook cleanly.

### Daily Loop

```sh
# 1. Start a logical task thread (decoupled from Git branches)
wl start "Stripe webhook retry" --next "Add exponential backoff"

# 2. Log a 3-second manual note anywhere in the repo (preserves sticky next_step)
wl "Waiting on API key rotation from ops"
worklog add "Blocked on staging webhook secret" --status blocked --next "Ping infra for staging secret"

# 3. Switch between parallel tasks or finish the active one
wl use                        # list open threads in this project (* = active)
wl use "stripe"               # switch active thread by title substring or ID prefix
wl done "Merged retry fix"    # mark completed and clear active pointer

# 4. Pull context for yourself or a fresh AI agent session
wl daily                      # morning briefing across repos: blockers first, [STALE] >72h
wl handoff                    # copy-ready <500-token Markdown block for a fresh agent
wl recap --week               # completed and active work grouped by project (or --days <n>)
```

### CLI Commands

| Command | Purpose |
| :--- | :--- |
| `worklog init` | Detect tools and idempotently wire config, DB, Git hooks, MCP, and `SKILL.md` (`--yes`, `--dry-run`, `--prompt`, `--json`) |
| `wl "<note>"` / `worklog add "<note>"` | Append a checkpoint to the active thread (`-p`, `-s`, `-n`/`--next`, `-t`, `-b`, `--source`) |
| `wl start "<title>"` | Create a new in-progress task thread and set it active (`-p`, `-n`/`--note`, `--next`, `-b`) |
| `wl use [<query>]` | List open threads or switch the active thread by ID prefix or title substring |
| `wl done ["<note>"]` | Complete the active thread, clear `next_step`, and clear the active pointer |
| `wl read` | List threads with filters (`--active`, `--status`, `--project`, `--limit`, `--include-archived`, `--json`, `--jsonl`) |
| `wl daily` | Cross-repo morning briefing sorted with blockers first and stale threads (`>72h`) flagged `[STALE]` |
| `wl handoff` | Deterministic `<500`-token Markdown context handoff (`--thread`, `--project`, `--limit`, `--json`) |
| `wl recap` | Time-window summary of completed and active work (`--week`, `--days <n>`, `--project`, `--json`, `--jsonl`) |
| `worklog mcp` | Run the local MCP server over stdio (`--db <path>`) |
| `worklog telemetry <on\|off\|status>` | Inspect or toggle anonymous CLI telemetry |
| `worklog feedback` | Open a pre-filled GitHub issue URL (`--title`, `--bug`, `--feature`, `--no-open`) |
| `worklog cloud` | View upcoming Phase 2 Cloud & Team waitlist details (`--open`, `--json`) |

Run `worklog <command> --help` for full flag details.

---

## How Capture Works (Passive First, Semantic Second)

Each project maintains **one active task thread**, decoupled from Git branches. Hopping branches (`git checkout`) to pull fixes or resolve merge conflicts never splits your task—the current branch is stored as metadata on each checkpoint, and passive updates never overwrite your active sticky `next_step`.

1. **Passive Local Git Hooks (`post-commit` & `post-merge`):**
   Installed into `.git/hooks/` using delimited marker blocks (preserving any existing hooks and skipping Git-tracked `core.hooksPath` directories such as `.husky/`). Commits and clean merges log automatically onto the active thread with `--source git --branch <branch>`, run backgrounded in `<200ms`, and always `exit 0` silently. (`post-checkout` is intentionally not installed.)
2. **Local MCP Server (`worklog mcp`):**
   Runs over stdio (JSON-RPC 2.0, zero stdout noise) for **Cursor** (`~/.cursor/mcp.json`) and **Claude Code** (`~/.claude.json`), exposing five deterministic tools:
   - `log_checkpoint` — record a milestone, decision, blocker, handoff, or completion
   - `start_thread` — start and activate a distinct task thread
   - `switch_thread` — list open threads or switch the active thread
   - `read_logs` — query active, blocked, or recent threads across projects
   - `get_handoff` — generate a compact `<500`-token resumption summary
3. **Lightweight `SKILL.md` Playbook ([templates/skills/SKILL.md](templates/skills/SKILL.md)):**
   A `<150`-line instruction block wired with HTML markers into `.github/copilot-instructions.md`, `GEMINI.md` / `~/.gemini/GEMINI.md`, and `.cursor/rules/worklog.mdc` so non-MCP and CLI agents load `worklog handoff` at session start and record semantic checkpoints without logging play-by-play edit noise. Use `worklog init --prompt` for custom agents.

---

## Configuration

Precedence (highest to lowest): CLI flags > `WORKLOG_*` environment variables > `~/.worklogrc` (JSON) > built-in defaults.

| `~/.worklogrc` key | Environment variable | Default |
| :--- | :--- | :--- |
| `dbPath` | `WORKLOG_DB_PATH` | `~/.worklog/log.db` |
| `defaultProject` | `WORKLOG_DEFAULT_PROJECT` | none (inferred from Git remote/root, then folder name) |
| `archiveAfterDays` | `WORKLOG_ARCHIVE_AFTER_DAYS` | `14` (completed threads older than this auto-archive) |
| `telemetryEnabled` | `WORKLOG_TELEMETRY` | `true` (`DO_NOT_TRACK=1` or `WORKLOG_NO_TELEMETRY=1` disables) |
| `redact` | none | `true` (always enabled) |

Set `WORKLOG_CONFIG` to load a custom config file path instead of `~/.worklogrc`.

---

## Security, Local Redaction & Privacy-First Telemetry

### Always-On Local Redaction

Before any thread title, checkpoint summary, or `next_step` is written to SQLite, WorkLog runs a deterministic local redaction filter (`src/core/redaction/`) that replaces sensitive values with typed markers (such as `[REDACTED:AWS_KEY]`, `[REDACTED:JWT]`, `[REDACTED:PRIVATE_IP]`):

- **Credentials & tokens:** PEM private keys, URL basic auth credentials, `Authorization: Bearer` tokens, JWTs, AWS access & secret keys, Anthropic (`sk-ant-...`), OpenAI (`sk-...`), GitHub (`gh*_`, `github_pat_`), Stripe (`sk_live_`/`sk_test_`/`rk_live_`/`rk_test_`), Slack (`xox*`), Google API/OAuth keys, and generic `password=`/`token=`/`secret=` assignments.
- **Internal infrastructure & PII:** RFC1918 private IPv4 addresses (`10.x`, `172.16-31.x`, `192.168.x`), internal corporate hostnames & URLs (`.internal`, `.corp`, `.local`, `.lan`, `.intranet`, `.priv`), and email addresses.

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

**Never collected in the telemetry payload:** repository names, project names, file paths, checkpoint summaries, `next_step` text, Git branches or commit messages, CLI flags or arguments, persistent user/machine IDs, or IP addresses.

**Opt out anytime (all three disable telemetry completely):**

```sh
worklog telemetry off        # persists telemetryEnabled: false in ~/.worklogrc
export DO_NOT_TRACK=1        # respected automatically
export WORKLOG_NO_TELEMETRY=1
```

Inspect your effective status anytime with `worklog telemetry status`.

---

## WorkLog Cloud & Team (Phase 2 Waitlist)

Phase 1 (local CLI, SQLite storage, Git hooks, MCP server, and `SKILL.md` playbook) is and remains **100% free, open-source (Apache-2.0), and offline-first**.

Interested in cross-device sync, shared team memory across engineers' coding agents, and automated Slack/Linear/GitHub rollups? Run:

```sh
worklog cloud          # view upcoming capabilities and waitlist link
worklog cloud --open   # open the waitlist page in your browser
```

---

## Contributing, Feedback & License

- **Bugs & feature requests:** Run `worklog feedback --bug` or `worklog feedback --feature` (or `--no-open` to print a pre-filled GitHub issue URL).
- **Questions & ideas:** [GitHub Discussions](https://github.com/worklog-sh/worklog/discussions).
- **Local development:**

```sh
npm install
npm run typecheck
npm test
npm run build
```

### Repository Layout

- `src/` — TypeScript CLI, core domain/views/redaction/telemetry, hooks, init, MCP, and SQLite storage
- `tests/` — integration test suites
- `templates/` — POSIX Git hook (`post-commit`, `post-merge`) and agent `SKILL.md` templates
- `.github/` — CI workflows and repo agent skills

Every folder has a short `README.md` documenting its boundaries. Agent rules live in [AGENTS.md](AGENTS.md).

Licensed under the [Apache License 2.0](LICENSE).
