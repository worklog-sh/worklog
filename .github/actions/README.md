# Actions

Local composite actions shared by the workflows in `../workflows`.

- `package-smoke/` — packs the CLI, installs the tarball globally, and runs the real `worklog`/`wl` commands. Used by `ci.yml`, `macos-smoke.yml`, and `release.yml`; the caller checks out the repo and sets up Node first.

**Rules**
- Keep job names in the calling workflows stable; branch protection requires them by name.
