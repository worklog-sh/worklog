# Contributing to WorkLog

Thanks for helping improve WorkLog! WorkLog is an open-source, local-first, zero-LLM context memory layer for developers and their AI agents.

## Before You Start

- Read [AGENTS.md](AGENTS.md) for the non-negotiable architectural rules (zero LLM calls, storage isolation via `StorageAdapter`, explicit MCP `threadId` targeting, always-on local redaction, and privacy-first telemetry).
- Read [CODE_STANDARDS.md](CODE_STANDARDS.md) for TypeScript, naming, testing, and documentation conventions.
- For large features or architecture changes, open a [GitHub Discussion](https://github.com/worklog-sh/worklog/discussions) or issue first so we can align before you write code.

## Local Development

Requirements: **Node.js `>=22.14.0`** and npm.

```sh
git clone https://github.com/worklog-sh/worklog.git
cd worklog
# better-sqlite3 ships prebuilt binaries; --ignore-scripts avoids unnecessary native rebuilds
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
```

## Pull Request Process

1. Fork the repository and create a branch from `main` (for example, `feat/<scope>` or `fix/<scope>`).
2. Keep changes focused and well-tested. Update the short `README.md` in any folder whose responsibilities or rules change.
3. Run `npm run typecheck`, `npm test`, and `npm run build` locally before opening a PR.
4. Open a pull request against `main` using the PR template.
5. All CI checks must pass and the repository maintainer (`@arielamosi`) reviews and merges every PR into `main`.

## Reporting Bugs & Security Issues

- **Bugs & feature requests:** Use the [issue tracker](https://github.com/worklog-sh/worklog/issues) or run `worklog feedback --bug` / `worklog feedback --feature`.
- **Security vulnerabilities:** Please do **not** open a public issue. Follow [SECURITY.md](SECURITY.md) instead.

## Releasing (Maintainers)

Releases are automated by [.github/workflows/release.yml](.github/workflows/release.yml):

1. Update `"version"` in `package.json` (and `package-lock.json` via `npm install --package-lock-only --ignore-scripts`) in a PR merged to `main`.
2. Pull `main`, then create and push an annotated tag matching `package.json`:
   ```sh
   git tag -a v0.1.0 -m "v0.1.0"
   git push origin v0.1.0
   ```
3. The `Release` workflow validates the tag, runs typecheck, tests, and a tarball CLI smoke test, publishes `@worklog-sh/worklog` to npm with `--provenance`, and creates the GitHub Release.
