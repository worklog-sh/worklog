---
name: pr-review-workflow
description: Use after completing any implementation task. Requires opening a PR to main from a new branch and running a DoD-only Senior Engineer review subagent to audit code quality, readability, design patterns, and Definition of Done compliance.
---

# Post-Implementation PR & Senior Review Workflow

Run this workflow after every implementation task once local typecheck, tests, and build pass.

## 1. Branch & Pull Request

1. Never commit or push implementation work directly to `main`.
2. Create a descriptive branch from `main` (e.g., `feat/<scope>` or `fix/<scope>`), commit the changes cleanly, and open a Pull Request targeting `main`.

## 2. Independent Senior Reviewer Subagent (DoD-Only Context)

Launch a read-only review subagent to audit the PR branch against `main`:

- **Persona:** Always a **Senior Engineer in the target domain** (e.g., Senior TypeScript Systems Engineer, Senior Storage/SQLite Engineer, Senior CLI/DX Engineer).
- **Strict context boundary:** Provide **only the Definition of Done (DoD)** and the branch/PR to inspect. Do **not** include architecture discussions, design Q&A rationale, or justifications—the code must stand on its own.
- **Quality bar:** The reviewer strictly flags:
  - Unreadable code, overly long files or functions, and duplicated logic.
  - Bad, vague, or inconsistent naming.
  - Missing separation of concerns or deviations from clean code and industry-standard design patterns.
  - Any DoD gap, edge case, or missing test coverage.
- **Required output:** Verdict (`APPROVE` or `REQUEST_CHANGES`), findings grouped by severity (`Critical`, `Important`, `Minor`) with `file:line` references and concrete fixes, and a per-item DoD checklist.

## 3. Address Findings & Re-Verify

1. Fix all valid `Critical` and `Important` findings (and clean `Minor` items).
2. Re-run `npm run typecheck`, `npm test`, and `npm run build`.
3. Commit and push the review fixes to the open PR branch.

## 4. Merge & Branch Cleanup

1. Once the PR is merged into `main`, always delete **both** the remote branch (`git push origin --delete <branch>`) and the local branch (`git branch -d <branch>`).
2. Fast-forward local `main` (`git checkout main && git pull --ff-only origin main`).
