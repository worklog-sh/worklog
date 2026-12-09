export type RedactionRule = {
  readonly id: string;
  readonly pattern: RegExp;
  readonly replacement: string;
};

/** Ordered from most specific to most general so typed markers are preserved and never double-redacted. */
export const DEFAULT_REDACTION_RULES: readonly RedactionRule[] = [
  {
    id: 'PEM_PRIVATE_KEY',
    pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    replacement: '[REDACTED:PEM_KEY]',
  },
  {
    id: 'URL_BASIC_AUTH',
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)([^:@\s/]+):([^@\s/]+)@/gi,
    replacement: '$1[REDACTED:URL_CREDENTIALS]@',
  },
  {
    id: 'AUTH_BEARER',
    pattern: /(\bAuthorization\s*:\s*Bearer\s+|\bBearer\s+)(?!\[REDACTED:[A-Z0-9_]+\])[A-Za-z0-9._~+/-]+=*/gi,
    replacement: '$1[REDACTED:BEARER_TOKEN]',
  },
  {
    id: 'JWT',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED:JWT]',
  },
  {
    id: 'AWS_ACCESS_KEY',
    pattern: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g,
    replacement: '[REDACTED:AWS_KEY]',
  },
  {
    id: 'AWS_SECRET_KEY',
    pattern: /(\b(?:aws_secret_access_key|aws_secret_key|aws_session_token)["']?\s*[:=]\s*["']?)(?!\[REDACTED:[A-Z0-9_]+\])[A-Za-z0-9/+=]{32,}(["']?)/gi,
    replacement: '$1[REDACTED:AWS_SECRET]$2',
  },
  {
    id: 'ANTHROPIC_KEY',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED:ANTHROPIC_KEY]',
  },
  {
    id: 'OPENAI_KEY',
    pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED:OPENAI_KEY]',
  },
  {
    id: 'GITHUB_TOKEN',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replacement: '[REDACTED:GITHUB_TOKEN]',
  },
  {
    id: 'STRIPE_KEY',
    pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    replacement: '[REDACTED:STRIPE_KEY]',
  },
  {
    id: 'SLACK_TOKEN',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replacement: '[REDACTED:SLACK_TOKEN]',
  },
  {
    id: 'GOOGLE_API_KEY',
    pattern: /\b(?:AIza[0-9A-Za-z_-]{35}|ya29\.[A-Za-z0-9_-]{20,})\b/g,
    replacement: '[REDACTED:GOOGLE_KEY]',
  },
  {
    id: 'GENERIC_SECRET_ASSIGNMENT',
    pattern: /(\b[\w.-]*(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key|password|passwd|secret|token)["']?\s*[:=]\s*)(?!\[REDACTED:[A-Z0-9_]+\])(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;]+)/gi,
    replacement: '$1[REDACTED:SECRET]',
  },
  {
    id: 'PRIVATE_CORP_URL',
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/(?:[A-Za-z0-9-]+\.)+(?:internal|corp|local|lan|intranet|priv)(?::\d{1,5})?(?:\/[^\s)\]"'<>]*)?/gi,
    replacement: '[REDACTED:INTERNAL_URL]',
  },
  {
    id: 'PRIVATE_IPV4',
    pattern: /(?<![\d.])(?:10(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2}|192\.168(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2})(?![\d.])/g,
    replacement: '[REDACTED:PRIVATE_IP]',
  },
  {
    id: 'INTERNAL_HOSTNAME',
    pattern: /\b(?:[A-Za-z0-9-]+\.)+(?:internal|corp|local|lan|intranet|priv)\b/gi,
    replacement: '[REDACTED:INTERNAL_HOST]',
  },
  {
    id: 'EMAIL_ADDRESS',
    pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    replacement: '[REDACTED:EMAIL]',
  },
];
