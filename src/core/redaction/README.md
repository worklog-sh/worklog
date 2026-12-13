# redaction

Deterministic, zero-dependency local redaction filter applied before every checkpoint write.

- `rules.ts` — ordered list of built-in `RedactionRule` definitions covering cloud/API keys, auth tokens, PEM keys, secret assignments, private IPs, internal hostnames/URLs, and emails
- `redact.ts` — `redactWithReport()` and `redactText()` engines supporting optional custom patterns
- `index.ts` — public barrel re-exported by `../redaction.ts`

**Rules**
- Never log, throw, or return raw matched secrets.
- Keep more specific patterns ahead of generic ones so typed `[REDACTED:<TYPE>]` markers are preserved and redaction stays idempotent.
- Never embed literal `http://`/`https://` URLs or real token prefixes in regex sources (enforced by `src/__tests__/architecture.test.ts`).
- Keep every rule linear-time (no catastrophic backtracking) with bounded repetitions and boundary anchors.
