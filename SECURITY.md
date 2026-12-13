# Security Policy

WorkLog handles local engineering notes, Git hooks, and MCP server traffic, so security and privacy are core requirements.

## Supported Versions

Security fixes are released on the latest `0.1.x` version.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or discussions.

Instead, use **GitHub Private Vulnerability Reporting**:

- [Report a vulnerability privately](https://github.com/worklog-sh/worklog/security/advisories/new)

Include as much detail as you safely can (WorkLog version, OS, Node.js version, reproduction steps, and impact). Please avoid including real credentials or private repository contents.

We aim to acknowledge reports within **3 business days** and coordinate a fix and disclosure timeline with you.

## High-Priority Security Scope

We are especially interested in reports involving:

- **Redaction bypasses** in `src/core/redaction/` where supported secret patterns, credentials, or internal hosts are persisted unredacted.
- **Command or shell injection** in Git hook templates (`templates/hooks/`), `worklog init`, or browser/CLI helpers.
- **Path traversal or unintended file modification** during `worklog init`, config loading, or SQLite storage access.
- **MCP server issues** in `src/mcp/` (stdout pollution, untrusted input handling, or resource exhaustion).
- **Telemetry privacy violations** where anything outside the allowlisted anonymous fields could be transmitted.
