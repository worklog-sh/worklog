# Workflows

`ci.yml` typechecks and tests every PR on Linux and Windows, with Node 22 and 24.

**Rules**
- Test the same Node versions that `package.json` supports.
- Install with `npm ci --ignore-scripts`. The SQLite library ships ready-made binaries, and without this flag npm tries to compile it and fails.
