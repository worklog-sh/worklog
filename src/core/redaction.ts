export type RedactionOptions = {
  customPatterns?: readonly RegExp[];
};

const REDACTION_MARKER = '[REDACTED]';

const REDACTION_RULES: ReadonlyArray<{
  pattern: RegExp;
  replacement: string;
}> = [
  {
    pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    replacement: REDACTION_MARKER,
  },
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
    replacement: `Bearer ${REDACTION_MARKER}`,
  },
  {
    pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    replacement: REDACTION_MARKER,
  },
  {
    pattern: /\b(?:sk-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
    replacement: REDACTION_MARKER,
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replacement: REDACTION_MARKER,
  },
  {
    pattern: /\bya29\.[A-Za-z0-9_-]+\b/g,
    replacement: REDACTION_MARKER,
  },
  {
    pattern: /(\b[\w.-]*(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|password|passwd|secret|token)[\w.-]*["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;]+)/gi,
    replacement: `$1${REDACTION_MARKER}`,
  },
  {
    pattern: /(^|\n)([ \t]*[A-Za-z_][A-Za-z0-9_]*[ \t]*=[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]*)/g,
    replacement: `$1$2${REDACTION_MARKER}`,
  },
  {
    pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    replacement: REDACTION_MARKER,
  },
];

export function redactText(text: string, options: RedactionOptions = {}): string {
  const redacted = REDACTION_RULES.reduce(
    (value, rule) => value.replace(rule.pattern, rule.replacement),
    text,
  );

  return (options.customPatterns ?? []).reduce(
    (value, pattern) => {
      const flags = `${pattern.flags.replace(/[gy]/g, '')}g`;
      return value.replace(new RegExp(pattern.source, flags), REDACTION_MARKER);
    },
    redacted,
  );
}
