import type { AppContext, ConfigOverrides, TelemetryAgent, WorkLogConfig } from '../core/index.js';
import type { ResolvedHooksDir } from '../hooks/types.js';

export type GitCommandResult = {
  readonly ok: boolean;
  readonly stdout: string;
};

export type InitRuntime = {
  readonly cwd: string;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly isTty?: boolean;
  readonly promptConfirm?: (question: string, plannedSteps: readonly WireStepResult[]) => Promise<boolean>;
  readonly findBinary?: (
    name: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => Promise<string | null>;
  readonly runGit?: (args: readonly string[], cwd: string) => Promise<GitCommandResult>;
  readonly resolveHooksDir?: (repoPath: string) => Promise<ResolvedHooksDir>;
  readonly loadConfig?: (overrides?: ConfigOverrides) => WorkLogConfig;
  readonly openApp?: (config: WorkLogConfig) => Promise<AppContext>;
  readonly skillTemplatePath?: string;
};

export type DetectedGit = {
  readonly inRepo: boolean;
  readonly root?: string;
  readonly hooksDir?: string;
  readonly isTrackedHooksPath: boolean;
};

export type DetectedCursor = {
  readonly detected: boolean;
  readonly mcpPath: string;
  readonly rulesPath?: string;
};

export type DetectedClaudeCode = {
  readonly detected: boolean;
  readonly mcpPath: string;
};

export type DetectedMcpTarget = {
  readonly label: string;
  readonly path: string;
  readonly allowedRoot?: string;
};

export type DetectedVsCodeMcpTarget = DetectedMcpTarget;

export type DetectedCopilot = {
  readonly detected: boolean;
  readonly instructionsPath?: string;
  readonly mcpTargets: readonly DetectedVsCodeMcpTarget[];
};

export type DetectedCopilotCli = {
  readonly detected: boolean;
  /** `~/.copilot`, or the resolved `COPILOT_HOME`, for user-facing labels. */
  readonly displayDir: string;
  readonly mcpPath: string;
  readonly skillPath: string;
};

export type DetectedGemini = {
  readonly detected: boolean;
  readonly instructionsPath: string;
};

export type DetectedAntigravity = {
  readonly detected: boolean;
  readonly mcpTargets: readonly DetectedMcpTarget[];
  readonly skillPath: string;
};

export type DetectedEnvironment = {
  readonly git: DetectedGit;
  readonly worklogOnPath: boolean;
  readonly cursor: DetectedCursor;
  readonly claudeCode: DetectedClaudeCode;
  readonly copilot: DetectedCopilot;
  readonly copilotCli: DetectedCopilotCli;
  readonly gemini: DetectedGemini;
  readonly antigravity: DetectedAntigravity;
};

export type InitOptions = {
  readonly yes?: boolean;
  readonly dryRun?: boolean;
  readonly prompt?: boolean;
  readonly skipMcp?: boolean;
  readonly skipSkills?: boolean;
  readonly dbPath?: string;
};

export type StepStatus = 'wired' | 'already_configured' | 'removed' | 'skipped' | 'warning';

export type StepCategory = 'config' | 'db' | 'hooks' | 'mcp' | 'skills';

export type WireStepResult = {
  readonly category: StepCategory;
  readonly target: string;
  readonly path?: string;
  readonly status: StepStatus;
  readonly detail: string;
  /** Agent this step configures; feeds the enum-only init telemetry. */
  readonly agent?: TelemetryAgent;
};

export type InitResult = {
  readonly dryRun: boolean;
  readonly cancelled: boolean;
  readonly detected: DetectedEnvironment;
  readonly steps: readonly WireStepResult[];
  readonly prompt?: string;
};
