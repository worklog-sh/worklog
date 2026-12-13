import { describe, expect, it } from 'vitest';
import { DEFAULT_REDACTION_RULES, redactText, redactWithReport } from '../redaction/index.js';

describe('redaction engine', () => {
  it('defines at least 15 distinct built-in rules', () => {
    expect(DEFAULT_REDACTION_RULES.length).toBeGreaterThanOrEqual(15);
    const ids = new Set(DEFAULT_REDACTION_RULES.map((rule) => rule.id));
    expect(ids.size).toBe(DEFAULT_REDACTION_RULES.length);
  });

  const SECRET_CASES: ReadonlyArray<{
    readonly ruleId: string;
    readonly marker: string;
    readonly input: string;
    readonly secrets: readonly string[];
  }> = [
    {
      ruleId: 'PEM_PRIVATE_KEY',
      marker: '[REDACTED:PEM_KEY]',
      input: 'key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestsecret\n-----END RSA PRIVATE KEY-----',
      secrets: ['MIIEowIBAAKCAQEAtestsecret'],
    },
    {
      ruleId: 'URL_BASIC_AUTH',
      marker: '[REDACTED:URL_CREDENTIALS]',
      input: 'clone https://alice:super-secret-pass@git.example.com/repo.git',
      secrets: ['alice:super-secret-pass', 'super-secret-pass'],
    },
    {
      ruleId: 'AUTH_BEARER',
      marker: '[REDACTED:BEARER_TOKEN]',
      input: 'Authorization: Bearer tok_abc123.def456+ghi==',
      secrets: ['tok_abc123.def456+ghi=='],
    },
    {
      ruleId: 'JWT',
      marker: '[REDACTED:JWT]',
      input: 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      secrets: ['SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'],
    },
    {
      ruleId: 'AWS_ACCESS_KEY',
      marker: '[REDACTED:AWS_KEY]',
      input: `AWS_ACCESS_KEY_ID=AKIA${'A'.repeat(16)}`,
      secrets: [`AKIA${'A'.repeat(16)}`],
    },
    {
      ruleId: 'AWS_SECRET_KEY',
      marker: '[REDACTED:AWS_SECRET]',
      input: `aws_secret_access_key=${'wJalrXUtnFEMI/K7MDENG/bPxRfiCY1234567890'}`,
      secrets: ['wJalrXUtnFEMI/K7MDENG/bPxRfiCY1234567890'],
    },
    {
      ruleId: 'ANTHROPIC_KEY',
      marker: '[REDACTED:ANTHROPIC_KEY]',
      input: `ANTHROPIC_API_KEY=sk-ant-${'a'.repeat(24)}`,
      secrets: [`sk-ant-${'a'.repeat(24)}`],
    },
    {
      ruleId: 'OPENAI_KEY',
      marker: '[REDACTED:OPENAI_KEY]',
      input: `OPENAI_API_KEY=sk-proj-${'b'.repeat(24)}`,
      secrets: [`sk-proj-${'b'.repeat(24)}`],
    },
    {
      ruleId: 'GITHUB_TOKEN',
      marker: '[REDACTED:GITHUB_TOKEN]',
      input: `GH_TOKEN=ghp_${'c'.repeat(24)} and github_pat_${'d'.repeat(24)}`,
      secrets: [`ghp_${'c'.repeat(24)}`, `github_pat_${'d'.repeat(24)}`],
    },
    {
      ruleId: 'STRIPE_KEY',
      marker: '[REDACTED:STRIPE_KEY]',
      input: `STRIPE=sk_live_${'e'.repeat(20)} rk_live_${'f'.repeat(20)}`,
      secrets: [`sk_live_${'e'.repeat(20)}`, `rk_live_${'f'.repeat(20)}`],
    },
    {
      ruleId: 'SLACK_TOKEN',
      marker: '[REDACTED:SLACK_TOKEN]',
      input: 'SLACK_BOT=xoxb-1234567890-abcdefghij',
      secrets: ['xoxb-1234567890-abcdefghij'],
    },
    {
      ruleId: 'GOOGLE_API_KEY',
      marker: '[REDACTED:GOOGLE_KEY]',
      input: `GOOGLE_KEY=AIza${'g'.repeat(35)}`,
      secrets: [`AIza${'g'.repeat(35)}`],
    },
    {
      ruleId: 'GENERIC_SECRET_ASSIGNMENT',
      marker: '[REDACTED:SECRET]',
      input: 'db_password="hunter2-secret" api_key=my-raw-key',
      secrets: ['hunter2-secret', 'my-raw-key'],
    },
    {
      ruleId: 'PRIVATE_CORP_URL',
      marker: '[REDACTED:INTERNAL_URL]',
      input: 'dashboard at https://metrics.prod.internal:8443/v1/health',
      secrets: ['metrics.prod.internal', '/v1/health'],
    },
    {
      ruleId: 'PRIVATE_IPV4',
      marker: '[REDACTED:PRIVATE_IP]',
      input: 'nodes 10.24.0.15, 172.16.5.4, and 192.168.1.42',
      secrets: ['10.24.0.15', '172.16.5.4', '192.168.1.42'],
    },
    {
      ruleId: 'INTERNAL_HOSTNAME',
      marker: '[REDACTED:INTERNAL_HOST]',
      input: 'ssh db-primary.corp and redis.staging.lan and printer.local',
      secrets: ['db-primary.corp', 'redis.staging.lan', 'printer.local'],
    },
    {
      ruleId: 'EMAIL_ADDRESS',
      marker: '[REDACTED:EMAIL]',
      input: 'ping alice.dev+work@example.com for review',
      secrets: ['alice.dev+work@example.com'],
    },
  ];

  it.each(SECRET_CASES)(
    'redacts $ruleId with $marker without leaking the secret',
    ({ ruleId, marker, input, secrets }) => {
      const report = redactWithReport(input);
      expect(report.text).toContain(marker);
      for (const secret of secrets) {
        expect(report.text).not.toContain(secret);
        expect(report.ruleIds.join(',')).not.toContain(secret);
      }
      expect(report.redactedCount).toBeGreaterThanOrEqual(1);
      expect(report.ruleIds).toContain(ruleId);
      // Idempotency: running redaction a second time changes nothing.
      expect(redactText(report.text)).toBe(report.text);
    },
  );

  it('preserves normal developer text without false positives', () => {
    const safeInputs = [
      'Updated /usr/local/bin/node and src/core/redaction/rules.ts',
      'Commit 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b on branch feat/wl-15',
      'Release v10.1.2 and bumped dep from 172.16.0 to 192.168.1',
      'Pagination defaults: limit=20, offset=0, NODE_ENV=production',
      'UUID 550e8400-e29b-41d4-a716-446655440000 and public IP 8.8.8.8',
      'Non-RFC1918 172.32.0.1 and 172.15.0.1 and 1.172.16.0.1',
    ];

    for (const input of safeInputs) {
      const report = redactWithReport(input);
      expect(report).toEqual({ text: input, redactedCount: 0, ruleIds: [] });
    }
  });

  it('applies custom patterns and records CUSTOM rule ID', () => {
    const report = redactWithReport('ticket-12345 and ticket-67890', {
      customPatterns: [/ticket-\d+/],
    });
    expect(report).toEqual({
      text: '[REDACTED:CUSTOM] and [REDACTED:CUSTOM]',
      redactedCount: 2,
      ruleIds: ['CUSTOM'],
    });
  });

  it('redacts truncated PEM/PGP keys, Basic auth, cookies, suffixed env vars, CLI flags, and common tokens', () => {
    const cases: ReadonlyArray<{ readonly input: string; readonly leak: string }> = [
      { input: '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtruncatedsecret', leak: 'truncatedsecret' },
      { input: '-----BEGIN PGP PRIVATE KEY BLOCK-----\nsecret-pgp-body\n-----END PGP PRIVATE KEY BLOCK-----', leak: 'secret-pgp-body' },
      { input: 'Authorization: Basic dXNlcjpzZWNyZXRwYXNzd29yZA==', leak: 'dXNlcjpzZWNyZXRwYXNzd29yZA==' },
      { input: 'Cookie: session=super-secret-cookie-value', leak: 'super-secret-cookie-value' },
      { input: 'API_KEY_PROD=super_secret_value_12345', leak: 'super_secret_value_12345' },
      { input: 'DB_PASSWORD_PRIMARY=MyS3cr3tPass!', leak: 'MyS3cr3tPass!' },
      { input: 'psql --password mySecretPassword123', leak: 'mySecretPassword123' },
      { input: 'curl -u admin:SuperSecret123 https://api.example.com', leak: 'SuperSecret123' },
      { input: `NPM=npm_${'a'.repeat(24)}`, leak: 'a'.repeat(24) },
      { input: `GITLAB=glpat-${'b'.repeat(24)}`, leak: 'b'.repeat(24) },
      { input: `SG=SG.${'c'.repeat(18)}.${'d'.repeat(24)}`, leak: 'd'.repeat(24) },
      { input: `https://hooks.slack.com/services/T12345678/B12345678/${'X'.repeat(24)}`, leak: 'X'.repeat(24) },
    ];
    for (const { input, leak } of cases) {
      const report = redactWithReport(input);
      expect(report.redactedCount).toBeGreaterThanOrEqual(1);
      expect(report.text).not.toContain(leak);
      expect(redactText(report.text)).toBe(report.text);
    }

    // Quoted AWS secret preserves its specific AWS_SECRET marker rather than being clobbered.
    const quotedAws = redactWithReport(`aws_secret_access_key="${'wJalrXUtnFEMI/K7MDENG/bPxRfiCY1234567890'}"`);
    expect(quotedAws.text).toBe('aws_secret_access_key="[REDACTED:AWS_SECRET]"');
    expect(quotedAws.ruleIds).toEqual(['AWS_SECRET_KEY']);
  });

  it('handles pathological ReDoS inputs in linear time (<50ms)', () => {
    const payloads = [
      `https://${'a.'.repeat(5000)}com`,
      `${'a.'.repeat(5000)}com`,
      `${'a'.repeat(15000)}@${'b'.repeat(4000)}!`,
      `${'-----BEGIN PRIVATE KEY-----\n\n'.repeat(200)}${'a'.repeat(5000)}`,
      `Bearer${' '.repeat(15000)}[REDACTED:BEARER_TOKEN]`,
      `Cookie:${' '.repeat(15000)}[REDACTED:COOKIE]`,
      `token=${' '.repeat(15000)}[REDACTED:SECRET]`,
      `--password${' '.repeat(15000)}[REDACTED:CLI_SECRET]`,
    ];
    for (const input of payloads) {
      const start = performance.now();
      redactWithReport(input);
      expect(performance.now() - start).toBeLessThan(50);
    }
  });
});
