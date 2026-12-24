import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TelemetryAgent } from '../../core/index.js';
import type { DetectedEnvironment, InitOptions, InitRuntime, WireStepResult } from '../types.js';
import { checkSafeTargetPath, readOptionalFile, writeFileAtomic } from './fs-utils.js';

export const SKILL_START_MARKER = '<!-- >>> worklog-skill-start -->';
export const SKILL_END_MARKER = '<!-- <<< worklog-skill-end -->';

const CURSOR_RULE_FRONTMATTER = [
  '---',
  'description: Use WorkLog CLI/MCP to load prior task context and log high-signal decisions, blockers, and handoffs.',
  'alwaysApply: true',
  '---',
].join('\n');

const STANDALONE_SKILL_FRONTMATTER = [
  '---',
  'name: worklog',
  'description: Use WorkLog CLI/MCP to load prior task context and log high-signal decisions, blockers, and handoffs.',
  '---',
].join('\n');

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n*/;

const normalizeLf = (text: string): string => text.replace(/\r\n/g, '\n');

const defaultSkillTemplatePath = (): string => {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'templates', 'skills', 'SKILL.md');
};

/** Loads templates/skills/SKILL.md and strips its YAML frontmatter for embedding. */
export const loadSkillBody = async (skillTemplatePath?: string): Promise<string> => {
  return (await loadSkillTemplate(skillTemplatePath)).body;
};

/** Loads templates/skills/SKILL.md split into its YAML frontmatter and Markdown body. */
export const loadSkillTemplate = async (
  skillTemplatePath?: string,
): Promise<{ readonly frontmatter?: string; readonly body: string }> => {
  const resolvedPath = skillTemplatePath ?? defaultSkillTemplatePath();
  const raw = normalizeLf(await fs.readFile(resolvedPath, 'utf8'));
  const frontmatter = FRONTMATTER_RE.exec(raw)?.[0].trim();
  return {
    ...(frontmatter === undefined || frontmatter === '' ? {} : { frontmatter }),
    body: raw.replace(FRONTMATTER_RE, '').trim(),
  };
};

type MarkerRange = { readonly start: number; readonly end: number };

const findSkillMarkerRange = (
  lines: readonly string[],
): { readonly ok: true; readonly range?: MarkerRange } | { readonly ok: false; readonly reason: string } => {
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trimEnd();
    if (trimmed === SKILL_START_MARKER) {
      starts.push(i);
    } else if (trimmed === SKILL_END_MARKER) {
      ends.push(i);
    }
  }

  if (starts.length === 0 && ends.length === 0) {
    return { ok: true };
  }
  if (starts.length !== 1 || ends.length !== 1) {
    return { ok: false, reason: 'Unbalanced or duplicate WorkLog skill markers (left untouched)' };
  }
  const start = starts[0];
  const end = ends[0];
  if (start === undefined || end === undefined || start >= end) {
    return { ok: false, reason: 'Inverted WorkLog skill markers (left untouched)' };
  }
  return { ok: true, range: { start, end } };
};

export type UpsertSkillResult =
  | { readonly ok: true; readonly content: string; readonly action: 'created' | 'appended' | 'updated' | 'unchanged' }
  | { readonly ok: false; readonly reason: string };

const FOREIGN_SKILL_REASON = 'Existing skill was not created by WorkLog (left untouched); remove it to let init manage this file';

/** Upserts the WorkLog HTML-comment marker block without clobbering surrounding instructions. */
export const upsertSkillBlock = (
  existing: string | undefined,
  skillBody: string,
  newFilePrefix?: string,
  requireExistingMarkers = false,
): UpsertSkillResult => {
  const block = `${SKILL_START_MARKER}\n${normalizeLf(skillBody).trim()}\n${SKILL_END_MARKER}`;

  if (existing === undefined) {
    const content = newFilePrefix === undefined
      ? `${block}\n`
      : `${newFilePrefix}\n\n${block}\n`;
    return { ok: true, content, action: 'created' };
  }

  const normalized = normalizeLf(existing);
  const lines = normalized.split('\n');
  const found = findSkillMarkerRange(lines);
  if (!found.ok) {
    return found;
  }

  if (found.range === undefined) {
    if (requireExistingMarkers) {
      return { ok: false, reason: FOREIGN_SKILL_REASON };
    }
    const trimmed = normalized.trimEnd();
    const content = trimmed === '' ? `${block}\n` : `${trimmed}\n\n${block}\n`;
    return { ok: true, content, action: 'appended' };
  }

  const updatedLines = [
    ...lines.slice(0, found.range.start),
    ...block.split('\n'),
    ...lines.slice(found.range.end + 1),
  ];
  const content = `${updatedLines.join('\n').trimEnd()}\n`;
  if (content === `${normalized.trimEnd()}\n` && normalized.endsWith('\n')) {
    return { ok: true, content: normalized, action: 'unchanged' };
  }
  return { ok: true, content, action: 'updated' };
};

type SkillTarget = {
  readonly label: string;
  readonly agent: TelemetryAgent;
  readonly filePath: string;
  readonly allowedRoot?: string;
  readonly newFilePrefix?: string;
  /** Prefer YAML frontmatter from SKILL.md when creating the file. */
  readonly useTemplateFrontmatter?: boolean;
  /** Only manage the file if it is new or already contains line-anchored WorkLog markers. */
  readonly requireOwnership?: boolean;
};

const wireSingleSkillTarget = async (
  target: SkillTarget,
  template: { readonly frontmatter?: string; readonly body: string },
  dryRun: boolean,
): Promise<WireStepResult> => {
  const safety = await checkSafeTargetPath(target.filePath, target.allowedRoot);
  if (!safety.safe) {
    return {
      category: 'skills',
      target: target.label,
      path: target.filePath,
      status: 'warning',
      detail: safety.reason,
    };
  }

  const existing = await readOptionalFile(target.filePath);
  const prefix = target.useTemplateFrontmatter === true
    ? (template.frontmatter ?? target.newFilePrefix)
    : target.newFilePrefix;
  const upserted = upsertSkillBlock(existing, template.body, prefix, target.requireOwnership === true);

  if (!upserted.ok) {
    return {
      category: 'skills',
      target: target.label,
      path: target.filePath,
      status: 'warning',
      detail: upserted.reason,
    };
  }

  if (upserted.action === 'unchanged') {
    return {
      category: 'skills',
      target: target.label,
      path: target.filePath,
      status: 'already_configured',
      detail: 'Instructions already up to date',
    };
  }

  if (!dryRun) {
    await writeFileAtomic(target.filePath, upserted.content);
  }

  return {
    category: 'skills',
    target: target.label,
    path: target.filePath,
    status: 'wired',
    detail: dryRun
      ? `Would update agent instructions (${upserted.action})`
      : `Updated agent instructions (${upserted.action})`,
  };
};

/** Idempotently wires SKILL.md instructions into detected Copilot, Copilot CLI, Gemini, Antigravity, and Cursor targets. */
export const wireSkillFiles = async (
  detected: DetectedEnvironment,
  runtime: Pick<InitRuntime, 'homeDir' | 'skillTemplatePath'>,
  options: Pick<InitOptions, 'dryRun' | 'skipSkills'>,
): Promise<readonly WireStepResult[]> => {
  if (options.skipSkills === true) {
    return [{
      category: 'skills',
      target: 'Agent instructions',
      status: 'skipped',
      detail: 'Skipped via --skip-skills',
    }];
  }

  const targets: SkillTarget[] = [];

  if (detected.copilot.detected && detected.copilot.instructionsPath !== undefined) {
    targets.push({
      label: 'Copilot instructions (.github/copilot-instructions.md)',
      agent: 'vscode',
      filePath: detected.copilot.instructionsPath,
      allowedRoot: detected.git.root ?? path.dirname(path.dirname(detected.copilot.instructionsPath)),
    });
  }

  if (detected.copilotCli.detected) {
    targets.push({
      label: `Copilot CLI skill (${detected.copilotCli.displayDir}/skills/worklog/SKILL.md)`,
      agent: 'copilot-cli',
      filePath: detected.copilotCli.skillPath,
      allowedRoot: path.dirname(path.dirname(path.dirname(detected.copilotCli.skillPath))),
      newFilePrefix: STANDALONE_SKILL_FRONTMATTER,
      useTemplateFrontmatter: true,
      requireOwnership: true,
    });
  }

  if (detected.gemini.detected) {
    const isHomeFile = path.resolve(detected.gemini.instructionsPath)
      === path.resolve(runtime.homeDir, '.gemini', 'GEMINI.md');
    targets.push({
      label: isHomeFile ? 'Gemini instructions (~/.gemini/GEMINI.md)' : 'Gemini instructions (GEMINI.md)',
      agent: 'gemini-cli',
      filePath: detected.gemini.instructionsPath,
      allowedRoot: isHomeFile ? runtime.homeDir : detected.git.root,
    });
  }

  if (detected.antigravity.detected) {
    targets.push({
      label: 'Antigravity skill (~/.gemini/config/skills/worklog/SKILL.md)',
      agent: 'antigravity',
      filePath: detected.antigravity.skillPath,
      allowedRoot: runtime.homeDir,
      newFilePrefix: STANDALONE_SKILL_FRONTMATTER,
      useTemplateFrontmatter: true,
      requireOwnership: true,
    });
  }

  if (detected.cursor.detected && detected.cursor.rulesPath !== undefined) {
    targets.push({
      label: 'Cursor rule (.cursor/rules/worklog.mdc)',
      agent: 'cursor',
      filePath: detected.cursor.rulesPath,
      ...(detected.git.root === undefined ? {} : { allowedRoot: detected.git.root }),
      newFilePrefix: CURSOR_RULE_FRONTMATTER,
    });
  }

  if (targets.length === 0) {
    return [{
      category: 'skills',
      target: 'Agent instructions',
      status: 'skipped',
      detail: 'No supported agent instruction targets detected',
    }];
  }

  const template = await loadSkillTemplate(runtime.skillTemplatePath);
  const dryRun = options.dryRun === true;
  const steps: WireStepResult[] = [];
  for (const target of targets) {
    steps.push({ ...(await wireSingleSkillTarget(target, template, dryRun)), agent: target.agent });
  }
  return steps;
};
