## Summary

<!-- Explain what changed and why. Link any related issue (e.g., Closes #123). -->

## Verification

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run build`

## Checklist

- [ ] Follows [AGENTS.md](https://github.com/worklog-sh/worklog/blob/main/AGENTS.md) and [CODE_STANDARDS.md](https://github.com/worklog-sh/worklog/blob/main/CODE_STANDARDS.md) (zero LLM calls, storage isolation via `StorageAdapter`, redaction before persistence)
- [ ] Updated affected documentation and folder `README.md` files
- [ ] Covered new behavior and edge cases with tests
- [ ] Verified no secrets, personal paths, or unrelated files are included
