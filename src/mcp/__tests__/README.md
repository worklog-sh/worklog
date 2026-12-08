# MCP Server Tests (`src/mcp/__tests__/`)

Integration and end-to-end tests for the WorkLog local MCP server:

- `server.test.ts`: In-memory MCP client-server tests covering tool discovery, all three tools, redaction, project normalization, and the full error handling matrix.
- `stdio.e2e.test.ts`: Spawns `startMcpServer()` over real `stdio` with a temporary SQLite database, verifies JSON-RPC framing (zero `stdout` pollution), runs all tools, and checks clean shutdown on `stdin` EOF and `SIGTERM`.
