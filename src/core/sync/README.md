# sync

Zero-dependency HTTP sync client and engine for syncing local WorkLog state with a `worklog-sync` server.

- `types.ts` — Zod wire schemas, `SyncError`, and public sync result types
- `token.ts` — CSPRNG `wl_sync_` sync token generator
- `client.ts` — bounded Node `fetch` wrapper for `/v1/sync/push`, `/v1/sync/pull`, and `/v1/sync/pair-code`
- `sync-engine.ts` — coalesced incremental push and paginated, redaction-safe pull orchestration
- `auto-sync.ts` — detached CLI trigger, 5m pull/backoff state (`~/.worklog/sync-auto.json`), and debounced MCP auto-sync
- `worker.ts` — silent detached background worker reading credentials from config/env (never `argv`)

**Rules**
- Never import SQLite directly; persist strictly through `StorageAdapter` (`storage/contracts.ts`).
- Never include `syncToken`, credentials, or raw server response bodies in errors.
- Always omit `activeThreadId` from pushed projects and sanitize pulled text before storing.
