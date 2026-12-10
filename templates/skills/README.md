# Skill Templates

Canonical `SKILL.md` template (`WL-13`) for non-MCP coding agents, installed by `worklog init` (`WL-09`).

## Constraints

- `SKILL.md` must stay strictly under 150 lines to prevent agent context bloat.
- Never hardcode secrets, tokens, URLs, or absolute local paths.
- Keep `SKILL.md` as the single source of truth; adapt lightweight editor pointers to reference it rather than duplicating the playbook.

## Lightweight Tool Pointers

- **Cursor (`.cursor/rules/worklog.mdc`):** Reference `SKILL.md` with `alwaysApply: false` and trigger on session start, task transitions, blockers, and handoffs.
- **GitHub Copilot (`.github/copilot-instructions.md`):** Add a short section pointing to `SKILL.md` for `worklog handoff`, `wl start`/`wl use`/`wl done`, and `worklog add`.
- **Gemini CLI (`GEMINI.md`):** Include a pointer to `SKILL.md` so non-MCP sessions load `worklog read --active --jsonl` at startup and log only semantic checkpoints.
