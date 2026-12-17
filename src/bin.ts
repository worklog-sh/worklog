#!/usr/bin/env node
import os from 'node:os';
import { runCli } from './cli/router.js';

process.exitCode = await runCli({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  env: process.env,
  homeDir: os.homedir(),
  io: {
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
  },
  isStdoutTTY: Boolean(process.stdout.isTTY),
  isStderrTTY: Boolean(process.stderr.isTTY),
  isStdinTTY: Boolean(process.stdin.isTTY),
  ...(process.stdout.columns === undefined ? {} : { columns: process.stdout.columns }),
  ...(process.argv[1] === undefined ? {} : { argv1: process.argv[1] }),
});
