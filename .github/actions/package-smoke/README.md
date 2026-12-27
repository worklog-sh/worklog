# Package smoke

Composite action that packs the CLI, checks the `dist/bin.js` shebang has no CRLF, installs the tarball globally, and runs the real `worklog`/`wl` commands against a temporary database with telemetry off.

**Rules**
- The caller checks out the repo and sets up Node first; pass `install-dependencies: 'false'` if it already ran `npm ci`.
- Every `run` step sets `shell: bash` so it behaves the same on Linux, Windows, and macOS.
