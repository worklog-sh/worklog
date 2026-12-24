import { describe, expect, it } from 'vitest';
import type { DetectedEnvironment, InitResult, WireStepResult } from '../../../init/index.js';
import { initTelemetryAgents } from '../init.js';

const step = (overrides: Partial<WireStepResult>): WireStepResult => ({
  category: 'mcp',
  target: 'target',
  status: 'wired',
  detail: '',
  ...overrides,
});

const result = (steps: readonly WireStepResult[], overrides: Partial<InitResult> = {}): InitResult => ({
  dryRun: false,
  cancelled: false,
  detected: {} as DetectedEnvironment,
  steps,
  ...overrides,
});

describe('initTelemetryAgents', () => {
  it('reports only agents whose step was wired or already configured', () => {
    const steps = [
      step({ category: 'db' }),
      step({ agent: 'cursor' }),
      step({ agent: 'claude-code', status: 'already_configured' }),
      step({ agent: 'vscode', status: 'warning' }),
      step({ category: 'skills', agent: 'copilot-cli', status: 'skipped' }),
      step({ category: 'skills', agent: 'cursor' }),
    ];
    expect(initTelemetryAgents(result(steps))).toEqual(['cursor', 'claude-code', 'cursor']);
    expect(initTelemetryAgents(result([step({ status: 'skipped' })]))).toEqual([]);
  });

  it('omits agents for dry runs, cancels, and prompts', () => {
    const steps = [step({ agent: 'cursor' })];
    expect(initTelemetryAgents(result(steps, { dryRun: true }))).toBeUndefined();
    expect(initTelemetryAgents(result(steps, { cancelled: true }))).toBeUndefined();
    expect(initTelemetryAgents(result(steps, { prompt: 'Continue?' }))).toBeUndefined();
  });
});