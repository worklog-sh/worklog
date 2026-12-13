export type RedactionRule = {
  readonly id: string;
  readonly pattern: RegExp;
  readonly replacement: string;
};

/** Ordered from most specific to most general so typed markers are preserved and never double-redacted. */
export const DEFAULT_REDACTION_RULES: readonly RedactionRule[] = [
  {
    id: 'PEM_PRIVATE_KEY',
    pattern: /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]{0,16384}?-----END (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY(?: BLOCK)?-----|[^\r\n]*(?:\r?\n(?![ \t]*\r?\n)[^\r\n]*)*)/g,
    replacement: '[REDACTED:PEM_KEY]',
  },
  {
    id: 'URL_BASIC_AUTH',
    pattern: /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]{0,15}:\/\/)([^:@\s/]{1,128}):([^@\s/]{1,256})@/gi,
    replacement: '$1[REDACTED:URL_CREDENTIALS]@',
  },
  {
    id: 'AUTH_BEARER',
    pattern: /(\bAuthorization\s*:\s*Bearer\s+|\bBearer\s+)(?=\S)(?!\[REDACTED:[A-Z0-9_]+\])[A-Za-z0-9._~+/-]+=*/gi,
    replacement: '$1[REDACTED:BEARER_TOKEN]',
  },
  {
    id: 'AUTH_BASIC',
    pattern: /(\bAuthorization\s*:\s*Basic\s+)(?=\S)(?!\[REDACTED:[A-Z0-9_]+\])[A-Za-z0-9+/=]{6,}/gi,
    replacement: '$1[REDACTED:BASIC_AUTH]',
  },
  {
    id: 'HTTP_COOKIE',
    pattern: /(\b(?:Set-)?Cookie[ \t]*:[ \t]*)(?=\S)(?!\[REDACTED:[A-Z0-9_]+\])[^\r\n]+/gi,
    replacement: '$1[REDACTED:COOKIE]',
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
    id: 'GITLAB_TOKEN',
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED:GITLAB_TOKEN]',
  },
  {
    id: 'NPM_TOKEN',
    pattern: /\bnpm_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED:NPM_TOKEN]',
  },
  {
    id: 'SENDGRID_KEY',
    pattern: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED:SENDGRID_KEY]',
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
    id: 'SLACK_WEBHOOK',
    pattern: /\bhttps?:\x2f\x2fhooks\.slack\.com\/services\/[A-Z0-9]{6,}\/[A-Z0-9]{6,}\/[A-Za-z0-9]{16,}\b/gi,
    replacement: '[REDACTED:SLACK_WEBHOOK]',
  },
  {
    id: 'GOOGLE_API_KEY',
    pattern: /\b(?:AIza[0-9A-Za-z_-]{35}|ya29\.[A-Za-z0-9_-]{20,})\b/g,
    replacement: '[REDACTED:GOOGLE_KEY]',
  },
  {
    id: 'CLI_CREDENTIAL_FLAG',
    pattern: /((?:--(?:password|passwd|token|api[-_]?key|secret|auth[-_]?token)|(?:-u|--user)(?=\s+[^\s:]+:\S+))\s+)(?=\S)(?!\[REDACTED:[A-Z0-9_]+\])(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;]+)/gi,
    replacement: '$1[REDACTED:CLI_SECRET]',
  },
  {
    id: 'GENERIC_SECRET_ASSIGNMENT',
    pattern: /(?<![\w.-])([\w.-]{0,64}(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key|password|passwd|secret|token)(?:[_-][A-Za-z0-9_-]{1,32})?["']?\s*[:=]\s*)(?=\S)(?!["']?\[REDACTED:[A-Z0-9_]+\])(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;]+)/gi,
    replacement: '$1[REDACTED:SECRET]',
  },
  {
    id: 'PRIVATE_CORP_URL',
    pattern: /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,15}:\/\/(?:[A-Za-z0-9-]{1,63}\.){1,15}(?:internal|corp|local|lan|intranet|priv)(?::\d{1,5})?(?:\/[^\s)\]"'<>]*)?/gi,
    replacement: '[REDACTED:INTERNAL_URL]',
  },
  {
    id: 'PRIVATE_IPV4',
    pattern: /(?<![\d.])(?:10(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2}|192\.168(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2})(?![\d.])/g,
    replacement: '[REDACTED:PRIVATE_IP]',
  },
  {
    id: 'INTERNAL_HOSTNAME',
    pattern: /(?<![A-Za-z0-9.-])(?:[A-Za-z0-9-]{1,63}\.){1,15}(?:internal|corp|local|lan|intranet|priv)\b/gi,
    replacement: '[REDACTED:INTERNAL_HOST]',
  },
  {
    id: 'EMAIL_ADDRESS',
    pattern: /(?<![A-Za-z0-9._%+-])[A-Z0-9._%+-]{1,64}@(?:[A-Z0-9-]{1,63}\.){1,10}[A-Z]{2,24}\b/gi,
    replacement: '[REDACTED:EMAIL]',
  },
];
