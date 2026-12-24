# MCP Server (`src/mcp/`)

Local stdio Model Context Protocol server exposing WorkLog's five deterministic tools (`log_checkpoint`, `start_thread`, `switch_thread`, `read_logs`, `get_handoff`) to external AI agents (Cursor, Claude Code, Copilot, Gemini, etc.).

## Rules

- **Zero LLM calls.** Every tool is a thin, deterministic adapter over `ThreadService` and `src/core/views/`.
- **Explicit thread targeting.** `log_checkpoint` requires a non-empty `threadId` (no fallback to `active_thread_id`, no implicit auto-creation, and rejects project mismatches). `start_thread` supports optional `setActive?: boolean` (default `true`) and `read_logs` / `get_handoff` surface full thread IDs.
- **Storage isolation.** Never import SQLite or call `openStorage` directly; `startMcpServer` opens storage through `openApp(config)` in `src/core/app.ts` unless a `StorageAdapter` is injected.
- **Strict stdio hygiene.** `stdout` carries only JSON-RPC frames from `StdioServerTransport`. Never write logs, banners, or warnings to `stdout`. Diagnostics go to `stderr` only when `WORKLOG_DEBUG=1` and omit user text and file paths.
- **Passive update hints.** `startMcpServer` triggers a detached update check on startup and attaches at most one `updateAvailable` object per process and per release on the first successful `read_logs`, `start_thread`, `switch_thread`, or `get_handoff` call (as a separate content block on `get_handoff` so its `<500`-token text is untouched)—never on `log_checkpoint` or errors, and with `0` bytes on `stderr`.
- **Graceful shutdown.** `SIGINT`, `SIGTERM`, and `stdin` EOF close the MCP server and owned storage cleanly without hanging the process.
- **Silent anonymous telemetry.** Via the injected `reportTelemetry`, the server sends one `mcp` event after the client's `initialized` notification (agent type normalized to a fixed enum) and at most one `mcp_tool` event per tool per session. Reporter failures are swallowed and never touch `stdout`/`stderr` or tool results.
