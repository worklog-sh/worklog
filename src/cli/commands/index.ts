import type { CommandEntry } from '../types.js';

/** Command registry: add one line per command; handlers load lazily. */
export const COMMANDS: readonly CommandEntry[] = [
  { name: 'add', usage: 'add "<note>"', summary: 'Log a checkpoint. Default when no command is given.', load: async () => (await import('./add.js')).handler },
  { name: 'read', usage: 'read', summary: 'List threads filtered by status or project.', load: async () => (await import('./read.js')).handler },
  { name: 'daily', usage: 'daily', summary: 'Morning briefing of blocked, active, and stale work.', load: async () => (await import('./daily.js')).handler },
  { name: 'handoff', usage: 'handoff', summary: 'Copy-ready context summary for a fresh agent session.', load: async () => (await import('./handoff.js')).handler },
];
