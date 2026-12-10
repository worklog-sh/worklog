import { DEFAULT_REDACTION_RULES, type RedactionRule } from './rules.js';

export type RedactionOptions = {
  readonly customPatterns?: readonly RegExp[];
};

export type RedactionResult = {
  readonly text: string;
  readonly redactedCount: number;
  readonly ruleIds: readonly string[];
};

const CUSTOM_RULE_ID = 'CUSTOM';
const CUSTOM_REPLACEMENT = '[REDACTED:CUSTOM]';

const toGlobalRegex = (pattern: RegExp): RegExp => {
  const flags = `${pattern.flags.replace(/[gy]/g, '')}g`;
  return new RegExp(pattern.source, flags);
};

const applyRule = (
  value: string,
  rule: RedactionRule,
): { text: string; count: number } => {
  const regex = toGlobalRegex(rule.pattern);
  const matches = value.match(regex);
  if (matches === null) {
    return { text: value, count: 0 };
  }
  return {
    text: value.replace(regex, rule.replacement),
    count: matches.length,
  };
};

/** Redacts secrets, PII, and internal targets deterministically and reports matched rule IDs without raw values. */
export const redactWithReport = (
  text: string,
  options: RedactionOptions = {},
): RedactionResult => {
  let current = text;
  let redactedCount = 0;
  const ruleIds: string[] = [];

  for (const rule of DEFAULT_REDACTION_RULES) {
    const applied = applyRule(current, rule);
    if (applied.count > 0) {
      current = applied.text;
      redactedCount += applied.count;
      ruleIds.push(rule.id);
    }
  }

  let customMatched = false;
  for (const pattern of options.customPatterns ?? []) {
    const applied = applyRule(current, {
      id: CUSTOM_RULE_ID,
      pattern,
      replacement: CUSTOM_REPLACEMENT,
    });
    if (applied.count > 0) {
      current = applied.text;
      redactedCount += applied.count;
      customMatched = true;
    }
  }
  if (customMatched) {
    ruleIds.push(CUSTOM_RULE_ID);
  }

  return { text: current, redactedCount, ruleIds };
};

export const redactText = (
  text: string,
  options: RedactionOptions = {},
): string => redactWithReport(text, options).text;
