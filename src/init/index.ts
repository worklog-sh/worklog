import { detectEnvironment } from './detect.js';
import { buildAgentSetupPrompt } from './prompt.js';
import type { InitOptions, InitResult, InitRuntime, WireStepResult } from './types.js';
import { wireBootstrap } from './wirers/bootstrap.js';
import { cleanupLegacyGitHooks } from './wirers/hooks.js';
import { wireMcpConfigs } from './wirers/mcp.js';
import { loadSkillBody, wireSkillFiles } from './wirers/skills.js';

export { defaultFindBinary, detectEnvironment } from './detect.js';
export { buildAgentSetupPrompt } from './prompt.js';
export {
  buildCopilotCliMcpEntry,
  buildMcpServerEntry,
  buildVsCodeMcpEntry,
  formatMcpSnippet,
  wireMcpConfigs,
  type CopilotCliMcpServerEntry,
  type McpServerEntry,
  type McpServersKey,
  type VsCodeMcpServerEntry,
} from './wirers/mcp.js';
export {
  loadSkillBody,
  SKILL_END_MARKER,
  SKILL_START_MARKER,
  upsertSkillBlock,
  wireSkillFiles,
  type UpsertSkillResult,
} from './wirers/skills.js';
export { wireBootstrap } from './wirers/bootstrap.js';
export { cleanupLegacyGitHooks } from './wirers/hooks.js';
export type {
  DetectedAntigravity,
  DetectedClaudeCode,
  DetectedCopilot,
  DetectedCopilotCli,
  DetectedCursor,
  DetectedEnvironment,
  DetectedGemini,
  DetectedGit,
  DetectedMcpTarget,
  DetectedVsCodeMcpTarget,
  GitCommandResult,
  InitOptions,
  InitResult,
  InitRuntime,
  StepCategory,
  StepStatus,
  WireStepResult,
} from './types.js';

const runWirers = async (
  detected: Awaited<ReturnType<typeof detectEnvironment>>,
  runtime: InitRuntime,
  options: InitOptions,
): Promise<readonly WireStepResult[]> => {
  const bootstrapSteps = await wireBootstrap(runtime, options);
  const hookSteps = await cleanupLegacyGitHooks(detected.git, options);
  const mcpSteps = await wireMcpConfigs(detected, options);
  const skillSteps = await wireSkillFiles(detected, runtime, options);

  return [
    ...bootstrapSteps,
    ...hookSteps,
    ...mcpSteps,
    ...skillSteps,
  ];
};

/** Orchestrates environment detection, optional TTY confirmation, and idempotent wiring. */
export const runInit = async (
  runtime: InitRuntime,
  options: InitOptions = {},
): Promise<InitResult> => {
  const detected = await detectEnvironment(runtime);

  if (options.prompt === true) {
    const skillBody = await loadSkillBody(runtime.skillTemplatePath);
    return {
      dryRun: true,
      cancelled: false,
      detected,
      steps: [],
      prompt: buildAgentSetupPrompt(detected, skillBody),
    };
  }

  const dryRun = options.dryRun === true;
  const shouldConfirm = !dryRun
    && options.yes !== true
    && runtime.isTty === true
    && runtime.promptConfirm !== undefined;

  if (shouldConfirm) {
    const plannedSteps = await runWirers(detected, runtime, { ...options, dryRun: true });
    const confirmed = await runtime.promptConfirm('Proceed with WorkLog setup? [Y/n] ', plannedSteps);
    if (!confirmed) {
      return {
        dryRun: false,
        cancelled: true,
        detected,
        steps: plannedSteps,
      };
    }
  }

  const steps = await runWirers(detected, runtime, options);
  return {
    dryRun,
    cancelled: false,
    detected,
    steps,
  };
};
