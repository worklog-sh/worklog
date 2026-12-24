---
name: privacy-telemetry
description: Use when working on WorkLog redaction, telemetry, logging output, error messages, or anything that writes user data to storage or sends data off the machine. Defines the exact redaction and telemetry rules.
---

# Privacy, Redaction, and Telemetry

## Redaction (before every write)

- Every checkpoint `summary` and `nextStep` passes through the deterministic redactor in `src/core/redaction.ts` **before** it reaches the `StorageAdapter`.
- Strip API keys, bearer tokens, private keys, AWS/GCP credentials, `.env` values, emails, and user-configured custom regexes.
- Storage adapters do not redact; callers do (see `src/core/checkpoint-writer.ts`). Never add a write path that skips the writer.
- Error messages must not include summaries, next steps, file contents, or file paths (paths can contain user names).

## Telemetry

- Fire-and-forget with a short timeout (`<500ms`). It never blocks and never throws.
- **Allowed fields only:** `event`, `command`, `cliVersion`, `os`, `arch`, `nodeVersion`, plus optional enum-only `agent` (on `mcp`/`mcp_tool`), `tool` (on `mcp_tool`), and `agents` (on `init`). Values come from fixed allowlists in `src/core/telemetry/constants.ts`; unknown client names map to `other` and are never sent raw.
- **Forbidden:** repo names, project names, file paths, summaries, Git metadata, flag values, and IP addresses.
- Respect `DO_NOT_TRACK=1`, `WORKLOG_NO_TELEMETRY=1`, `CI` / `GITHUB_ACTIONS`, and `worklog telemetry off`.
- Show a one-line disclosure on first run to `stderr` (never `stdout` or `mcp`).
