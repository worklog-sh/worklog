import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n*/;

const normalizeLf = (text: string): string => text.replace(/\r\n/g, '\n');

const defaultSkillTemplatePath = (): string => {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'templates', 'skills', 'SKILL.md');
};

/** Loads templates/skills/SKILL.md and strips its YAML frontmatter for embedding. */
export const loadSkillBody = async (skillTemplatePath?: string): Promise<string> => {
  const resolvedPath = skillTemplatePath ?? defaultSkillTemplatePath();
  const raw = await fs.readFile(resolvedPath, 'utf8');
  return normalizeLf(raw).replace(FRONTMATTER_RE, '').trim();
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

/** Upserts the WorkLog HTML-comment marker block without clobbering surrounding instructions. */
export const upsertSkillBlock = (
  existing: string | undefined,
  skillBody: string,
  newFilePrefix?: string,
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

const wireSingleSkillTarget = async (input: {
  readonly label: string;
  readonly filePath: string;
  readonly allowedRoot?: string;
  readonly skillBody: string;
  readonly newFilePrefix?: string;
  readonly dryRun: boolean;
}): Promise<WireStepResult> => {
  const safety = await checkSafeTargetPath(input.filePath, input.allowedRoot);
  if (!safety.safe) {
    return {
      category: 'skills',
      target: input.label,
      path: input.filePath,
      status: 'warning',
      detail: safety.reason,
    };
  }

  const existing = await readOptionalFile(input.filePath);
  const upserted = upsertSkillBlock(existing, input.skillBody, input.newFilePrefix);

  if (!upserted.ok) {
    return {
      category: 'skills',
      target: input.label,
      path: input.filePath,
      status: 'warning',
      detail: upserted.reason,
    };
  }

  if (upserted.action === 'unchanged') {
    return {
      category: 'skills',
      target: input.label,
      path: input.filePath,
      status: 'already_configured',
      detail: 'Instructions already up to date',
    };
  }

  if (!input.dryRun) {
    await writeFileAtomic(input.filePath, upserted.content);
  }

  return {
    category: 'skills',
    target: input.label,
    path: input.filePath,
    status: 'wired',
    detail: input.dryRun
      ? `Would update agent instructions (${upserted.action})`
      : `Updated agent instructions (${upserted.action})`,
  };
};

/** Idempotently wires SKILL.md instructions into detected Copilot, Gemini, and Cursor targets. */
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

  const targets: Array<{
    readonly label: string;
    readonly filePath: string;
    readonly allowedRoot?: string;
    readonly newFilePrefix?: string;
  }> = [];

  if (detected.copilot.detected && detected.copilot.instructionsPath !== undefined) {
    targets.push({
      label: 'Copilot instructions (.github/copilot-instructions.md)',
      filePath: detected.copilot.instructionsPath,
      allowedRoot: detected.git.root ?? path.dirname(path.dirname(detected.copilot.instructionsPath)),
    });
  }

  if (detected.gemini.detected) {
    const isHomeFile = path.resolve(detected.gemini.instructionsPath)
      === path.resolve(runtime.homeDir, '.gemini', 'GEMINI.md');
    targets.push({
      label: isHomeFile ? 'Gemini instructions (~/.gemini/GEMINI.md)' : 'Gemini instructions (GEMINI.md)',
      filePath: detected.gemini.instructionsPath,
      allowedRoot: isHomeFile ? runtime.homeDir : detected.git.root,
    });
  }

  if (detected.cursor.detected && detected.cursor.rulesPath !== undefined) {
    targets.push({
      label: 'Cursor rule (.cursor/rules/worklog.mdc)',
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

  const skillBody = await loadSkillBody(runtime.skillTemplatePath);
  const dryRun = options.dryRun === true;
  const steps: WireStepResult[] = [];
  for (const target of targets) {
    steps.push(await wireSingleSkillTarget({
      label: target.label,
      filePath: target.filePath,
      ...(target.allowedRoot === undefined ? {} : { allowedRoot: target.allowedRoot }),
      skillBody,
      ...(target.newFilePrefix === undefined ? {} : { newFilePrefix: target.newFilePrefix }),
      dryRun,
    }));
  }
  return steps;
};
