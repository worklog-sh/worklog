import type { CommandEntry } from '../types.js';

/** Command registry: add one line per command; handlers load lazily. */
export const COMMANDS: readonly CommandEntry[] = [
  { name: 'add', usage: 'add "<note>"', summary: 'Log a checkpoint. Default when no command is given.', load: async () => (await import('./add.js')).handler },
];
