# Workflows

- `ci.yml` ? typecheck and tests on Ubuntu and Windows ? Node 22 and 24, for pushes to `main` and every PR.

## Rules

- Keep the matrix aligned with `engines.node` in `package.json`.
- Install with `npm ci --ignore-scripts`: better-sqlite3 ships prebuilt binaries, and npm's implicit `node-gyp rebuild` fails on runners without build tools.
