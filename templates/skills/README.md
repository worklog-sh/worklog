# Skill Templates

Canonical `SKILL.md` agent playbook (`WL-13`), installed idempotently by `worklog init` (`WL-09`). Guides agents to prefer WorkLog's MCP tools (`get_handoff`, `read_logs`, `start_thread`, `switch_thread`, `log_checkpoint`) when configured and fall back to the `worklog` / `wl` CLI otherwise.

## Constraints

- `SKILL.md` must stay strictly under 150 lines to prevent agent context bloat.
- Never hardcode secrets, tokens, URLs, or absolute local paths.
- Keep `SKILL.md` as the single source of truth; `src/init/wirers/skills.ts` embeds it inside `<!-- >>> worklog-skill-start -->` / `<!-- <<< worklog-skill-end -->` markers.

## Auto-Wired Targets

- **Cursor (`.cursor/rules/worklog.mdc`):** Installed with `alwaysApply: true` frontmatter.
- **GitHub Copilot CLI (`~/.copilot/skills/worklog/SKILL.md`):** Installed as a standalone skill with YAML frontmatter (respects `COPILOT_HOME`; never overwrites a foreign skill).
- **VS Code GitHub Copilot (`.github/copilot-instructions.md`):** Upserted inside HTML comment markers alongside any existing repo instructions.
- **Gemini CLI (`GEMINI.md` or `~/.gemini/GEMINI.md`):** Upserted inside HTML comment markers.
