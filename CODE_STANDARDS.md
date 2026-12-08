# Code Standards

These standards guide the TypeScript CLI package as it is built. Revisit open decisions when the implementation makes them concrete.

## Scope and decisions

- Use npm for package management.
- Keep database-engine and schema decisions out of this document.
- The CLI starts and hosts the MCP server in the same process. It remains running until stopped or the computer shuts down; handle shutdown signals and close resources gracefully.
- Choose and document the MCP SDK and transport when implementing MCP. Keep MCP-specific code behind an adapter so it does not shape the domain.

## Architecture

- Separate domain rules from application use cases and external adapters such as the CLI, MCP, filesystem, and persistence.
- Keep dependencies pointing inward: domain code must not depend on transport, persistence, or CLI details.
- Put orchestration in use cases; keep adapters focused on translating inputs and outputs.
- Prefer simple, explicit designs. Introduce a design pattern only when it clarifies a real responsibility or variation; avoid speculative abstractions.
- Keep modules cohesive and small enough to understand without navigating unrelated concerns.

## TypeScript

- Enable strict type checking and keep it enabled.
- Prefer `type` aliases for application-defined shapes and unions. Do not prefix type names with `I`.
- Prefer functions and composition. Use classes when identity, encapsulated mutable state, or lifecycle behavior makes them a clearer fit.
- Do not use `any`. Use `unknown` for untrusted values and narrow or validate them before use.
- Avoid non-null assertions and type assertions when a guard or a more precise type can express the invariant.
- Model expected outcomes explicitly; do not hide failures behind empty values or silent fallbacks.

## Style and naming

- Follow Airbnb-style conventions, enforced consistently by the repository's formatter and linter.
- Use descriptive names and consistent `camelCase` for values and functions, `PascalCase` for types, and `UPPER_SNAKE_CASE` only for true constants.
- Keep functions focused, make side effects visible, and avoid hidden global state.
- Prefer clear control flow over clever or overly compact code.
- Add comments only to explain non-obvious intent or constraints. One line max; if more is needed, write it in the folder README and reference it (`see src/storage/README.md#git-hooks`).
- Every folder has a short, plain-language `README.md` with its context and rules. Write it for a human reader and update it in the same change as the folder.

## Errors and process lifecycle

- Report actionable errors at CLI boundaries with a non-zero exit code; keep internal errors useful for diagnosis without leaking sensitive data.
- Preserve the original cause when adding context to an error.
- Handle expected shutdown signals, stop accepting new work, and close active server and persistence resources before exiting.
- Do not silently swallow errors. Handle an error at the layer that can meaningfully recover or report it.

## Testing

- Use a maintained TypeScript-capable test runner (default: Vitest) and npm scripts for repeatable checks.
- Unit-test domain rules and use cases; add integration tests for important adapter boundaries and CLI behavior.
- Cover success paths, invalid input, and meaningful failure and shutdown behavior.
- Keep tests deterministic and independent of developer machine state. Use temporary resources for filesystem or local-process tests.
- Run linting, type checking, and relevant tests before merging changes.

## Dependencies and package behavior

- Keep runtime dependencies minimal; prefer Node.js built-ins when they are sufficient.
- Add a dependency only when it provides clear value, and keep it in the appropriate dependency group.
- Declare supported Node.js versions in package metadata and test against that declared range.
- Keep CLI output and exit behavior predictable; send machine-readable output to stdout and diagnostics to stderr when both are needed.
- Avoid starting background or detached processes implicitly. The foreground CLI process owns the server lifecycle.

## Pull request checklist

- [ ] Changes follow the architecture and type-safety standards above.
- [ ] Public CLI or MCP behavior and relevant documentation are updated.
- [ ] Lint, type checking, and relevant tests pass.
- [ ] Errors and shutdown paths are handled deliberately.
- [ ] New dependencies and compatibility changes are justified.
