import { describe, expect, it } from 'vitest';
import type { DetectedEnvironment, InitResult } from '../../../init/index.js';
import { initTelemetryAgents } from '../init.js';

const detected = (present: readonly string[]): DetectedEnvironment => {
  const flag = (name: string) => ({ detected: present.includes(name) });
  return {
    claudeCode: flag('claudeCode'),
    cursor: flag('cursor'),
    copilot: flag('copilot'),
    copilotCli: flag('copilotCli'),
    gemini: flag('gemini'),
    antigravity: flag('antigravity'),
  } as unknown as DetectedEnvironment;
};

const result = (present: readonly string[], overrides: Partial<InitResult> = {}): InitResult => ({
  dryRun: false,
  cancelled: false,
  steps: [],
  detected: detected(present),
  ...overrides,
});

describe('initTelemetryAgents', () => {
  it('maps detected agents to the telemetry enum without any paths or labels', () => {
    const all = ['claudeCode', 'cursor', 'copilot', 'copilotCli', 'gemini', 'antigravity'];
    expect(initTelemetryAgents(result(all), {})).toEqual([
      'claude-code',
      'cursor',
      'vscode',
      'copilot-cli',
      'gemini-cli',
      'antigravity',
    ]);
    expect(initTelemetryAgents(result(['cursor']), {})).toEqual(['cursor']);
    expect(initTelemetryAgents(result([]), {})).toEqual([]);
  });

  it('omits agents for dry runs, cancels, prompts, or fully skipped wiring', () => {
    const present = ['cursor', 'claudeCode'];
    expect(initTelemetryAgents(result(present, { dryRun: true }), {})).toBeUndefined();
    expect(initTelemetryAgents(result(present, { cancelled: true }), {})).toBeUndefined();
    expect(initTelemetryAgents(result(present, { prompt: 'Continue?' }), {})).toBeUndefined();
    expect(initTelemetryAgents(result(present), { skipMcp: true, skipSkills: true })).toBeUndefined();
  });

  it('drops Gemini when skills are skipped because it only receives instructions', () => {
    expect(initTelemetryAgents(result(['gemini', 'cursor']), { skipSkills: true })).toEqual(['cursor']);
  });
});
