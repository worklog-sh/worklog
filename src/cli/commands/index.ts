import type { CommandEntry } from '../types.js';

/** Command registry: add one line per command; handlers load lazily. */
export const COMMANDS: readonly CommandEntry[] = [
  { name: 'add', usage: 'add "<note>"', summary: 'Log a checkpoint (shorthand: wl "<note>").', load: async () => (await import('./add.js')).handler },
  { name: 'start', usage: 'start "<title>"', summary: 'Start a new thread and set it active.', load: async () => (await import('./start.js')).handler },
  { name: 'use', usage: 'use [<query>]', summary: 'List open threads or switch the active thread.', load: async () => (await import('./use.js')).handler },
  { name: 'done', usage: 'done ["<note>"]', summary: 'Complete the active or specified thread.', load: async () => (await import('./done.js')).handler },
  { name: 'read', usage: 'read', summary: 'List threads filtered by status or project.', load: async () => (await import('./read.js')).handler },
  { name: 'status', usage: 'status', summary: 'Live view of blocked, in-progress, and stale work (default for bare wl).', load: async () => (await import('./status.js')).handler },
  { name: 'daily', usage: 'daily [--days <n>]', summary: 'Standup briefing of recently done, in-progress, and blocked work.', load: async () => (await import('./daily.js')).handler },
  { name: 'handoff', usage: 'handoff', summary: 'Copy-ready context summary for a fresh agent session.', load: async () => (await import('./handoff.js')).handler },
  { name: 'recap', usage: 'recap [--week | --days <n>]', summary: 'Summarize completed and active work over a time window.', load: async () => (await import('./recap.js')).handler },
  { name: 'telemetry', usage: 'telemetry <on|off|status>', summary: 'Inspect or toggle anonymous CLI usage telemetry.', load: async () => (await import('./telemetry.js')).handler },
  { name: 'feedback', usage: 'feedback', summary: 'Open a pre-filled GitHub issue URL.', load: async () => (await import('./feedback.js')).handler },
  { name: 'init', usage: 'init [options]', summary: 'Auto-configure WorkLog MCP servers and agent instructions.', load: async () => (await import('./init.js')).handler },
  { name: 'mcp', usage: 'mcp [--db <path>]', summary: 'Run the WorkLog MCP server over stdio.', load: async () => (await import('./mcp.js')).handler },
  { name: 'sync', usage: 'sync [--push-only | --pull-only] [--json]', summary: 'Sync local logs with a worklog-sync server.', load: async () => (await import('./sync.js')).handler },
  { name: 'cloud', usage: 'cloud [--open] [--json]', summary: 'Show sync status and WorkLog Cloud & Team waitlist.', load: async () => (await import('./cloud.js')).handler },
];
