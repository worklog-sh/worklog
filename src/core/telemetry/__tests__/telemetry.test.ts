import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TELEMETRY_ENDPOINT,
  TELEMETRY_BASE_FIELDS,
  TELEMETRY_FIELDS,
  TELEMETRY_NOTICE_LINE,
  buildTelemetryPayload,
  evaluateTelemetryStatus,
  maybeShowTelemetryNotice,
  normalizeAgentName,
  noticeMarkerPath,
  recordCliTelemetry,
  resolveTelemetryEndpoint,
  sendTelemetry,
  updateTelemetryPreference,
} from '../index.js';

const tempDirs: string[] = [];
const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-telemetry-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('telemetry payload & allowlist', () => {
  it('allows only known subcommands and emits the exact 6 allowlisted keys', () => {
    const payload = buildTelemetryPayload('daily', {
      cliVersion: '0.1.0',
      os: 'darwin',
      arch: 'arm64',
      nodeVersion: 'v22.15.0',
    });

    expect(payload).toEqual({
      event: 'cli_command',
      command: 'daily',
      cliVersion: '0.1.0',
      os: 'darwin',
      arch: 'arm64',
      nodeVersion: 'v22.15.0',
    });
    expect(Object.keys(JSON.parse(JSON.stringify(payload))).sort()).toEqual([...TELEMETRY_BASE_FIELDS].sort());
    expect(buildTelemetryPayload('cloud', {
      cliVersion: '0.1.0',
      os: 'darwin',
      arch: 'arm64',
      nodeVersion: 'v22.15.0',
    })).toMatchObject({ event: 'cli_command', command: 'cloud' });
    expect(buildTelemetryPayload('star_prompt', {
      cliVersion: '0.1.0',
      os: 'darwin',
      arch: 'arm64',
      nodeVersion: 'v22.15.0',
    })).toMatchObject({ event: 'cli_command', command: 'star_prompt' });
  });

  it('rejects unknown commands and free-text notes', () => {
    const env = { cliVersion: '0.1.0', os: 'linux' as const, arch: 'x64', nodeVersion: 'v22.15.0' };
    expect(buildTelemetryPayload('fixed secret auth bug', env)).toBeNull();
    expect(buildTelemetryPayload('--project=secret-repo', env)).toBeNull();
    expect(buildTelemetryPayload('', env)).toBeNull();
  });

  it('keeps optional enum extras only on the commands that own them', () => {
    const env = { cliVersion: '0.1.0', os: 'linux' as const, arch: 'x64', nodeVersion: 'v22.15.0' };

    expect(buildTelemetryPayload('mcp', env, { agent: 'cursor' })).toMatchObject({ command: 'mcp', agent: 'cursor' });
    expect(buildTelemetryPayload('mcp_tool', env, { tool: 'get_handoff', agent: 'claude-code' })).toMatchObject({
      command: 'mcp_tool',
      tool: 'get_handoff',
      agent: 'claude-code',
    });
    expect(buildTelemetryPayload('mcp_tool', env, { agent: 'cursor' })).toBeNull();
    expect(buildTelemetryPayload('mcp_tool', env, { tool: 'rm -rf' as never })).toBeNull();

    const daily = buildTelemetryPayload('daily', env, { agent: 'cursor', tool: 'read_logs', agents: ['cursor'] });
    expect(Object.keys(daily ?? {}).sort()).toEqual([...TELEMETRY_BASE_FIELDS].sort());

    const init = buildTelemetryPayload('init', env, {
      agents: ['vscode', 'cursor', 'cursor', 'my-secret-repo' as never],
      agent: 'cursor',
    });
    expect(init).toMatchObject({ command: 'init', agents: ['cursor', 'vscode'] });
    expect(init).not.toHaveProperty('agent');

    for (const payload of [daily, init, buildTelemetryPayload('mcp_tool', env, { tool: 'read_logs', agent: 'other' })]) {
      for (const key of Object.keys(payload ?? {})) {
        expect(TELEMETRY_FIELDS).toContain(key);
      }
    }
  });

  it('normalizes MCP client names to a fixed agent enum and never echoes raw names', () => {
    expect(normalizeAgentName('claude-code')).toBe('claude-code');
    expect(normalizeAgentName('claude-ai')).toBe('claude-desktop');
    expect(normalizeAgentName('cursor-vscode')).toBe('cursor');
    expect(normalizeAgentName('Visual Studio Code')).toBe('vscode');
    expect(normalizeAgentName('github-copilot-developer')).toBe('copilot-cli');
    expect(normalizeAgentName('gemini-cli-mcp-client')).toBe('gemini-cli');
    expect(normalizeAgentName('codex-mcp-client')).toBe('codex');
    expect(normalizeAgentName('acme-internal-agent')).toBe('other');
    expect(normalizeAgentName('')).toBe('other');
    expect(normalizeAgentName(undefined)).toBe('other');
    expect(normalizeAgentName(42)).toBe('other');
  });
});

describe('telemetry transport', () => {
  it('aborts slow requests under 500ms and swallows errors', async () => {
    const slowFetch = vi.fn((_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });

    const start = Date.now();
    await sendTelemetry({
      endpoint: 'https://telemetry.example.test/collect',
      payload: {
        event: 'cli_command',
        command: 'recap',
        cliVersion: '0.1.0',
        os: 'darwin',
        arch: 'arm64',
        nodeVersion: 'v22.15.0',
      },
      timeoutMs: 50,
      fetchImpl: slowFetch as unknown as typeof fetch,
    });
    const elapsed = Date.now() - start;

    expect(slowFetch).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(500);
  });

  it('swallows network failures and HTTP 500 responses', async () => {
    const failingFetch = vi.fn().mockRejectedValue(new Error('ENOTFOUND'));
    const serverErrFetch = vi.fn().mockResolvedValue(new Response('err', { status: 500 }));
    const payload = {
      event: 'cli_command' as const,
      command: 'daily' as const,
      cliVersion: '0.1.0',
      os: 'darwin' as const,
      arch: 'arm64',
      nodeVersion: 'v22.15.0',
    };

    await expect(sendTelemetry({ endpoint: 'https://telemetry.example.test', payload, fetchImpl: failingFetch })).resolves.toBeUndefined();
    await expect(sendTelemetry({ endpoint: 'https://telemetry.example.test', payload, fetchImpl: serverErrFetch })).resolves.toBeUndefined();
  });
});

describe('telemetry opt-outs & recordCliTelemetry', () => {
  it('makes zero network calls when opted out via config or env vars', () => {
    const homeDir = makeTempDir();
    const fetchImpl = vi.fn();
    const baseDeps = {
      homeDir,
      cwd: homeDir,
      cliVersion: '0.1.0',
      writeStderr: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    };

    recordCliTelemetry('daily', { telemetryEnabled: false }, { ...baseDeps, env: {} });
    recordCliTelemetry('daily', { telemetryEnabled: false }, { ...baseDeps, env: { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('daily', { telemetryEnabled: true }, { ...baseDeps, env: { DO_NOT_TRACK: '1' } });
    recordCliTelemetry('daily', { telemetryEnabled: true }, { ...baseDeps, env: { DO_NOT_TRACK: '1', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('daily', { telemetryEnabled: true }, { ...baseDeps, env: { WORKLOG_NO_TELEMETRY: '1', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('daily', { telemetryEnabled: true }, { ...baseDeps, env: { WORKLOG_TELEMETRY: '0', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('daily', { telemetryEnabled: true }, { ...baseDeps, env: { CI: 'true', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('daily', { telemetryEnabled: true }, { ...baseDeps, env: { CI: '1', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('daily', { telemetryEnabled: true }, { ...baseDeps, env: { GITHUB_ACTIONS: 'true', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    const mcpToolExtras = { extras: { tool: 'get_handoff', agent: 'cursor' } as const };
    recordCliTelemetry('mcp_tool', { telemetryEnabled: false }, { ...baseDeps, ...mcpToolExtras, env: { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('mcp_tool', { telemetryEnabled: true }, { ...baseDeps, ...mcpToolExtras, env: { DO_NOT_TRACK: '1', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('mcp_tool', { telemetryEnabled: true }, { ...baseDeps, ...mcpToolExtras, env: { WORKLOG_NO_TELEMETRY: '1', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });
    recordCliTelemetry('mcp_tool', { telemetryEnabled: true }, { ...baseDeps, ...mcpToolExtras, env: { CI: 'true', WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test' } });

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('resolves the default collector endpoint and honors WORKLOG_TELEMETRY_ENDPOINT overrides', () => {
    expect(DEFAULT_TELEMETRY_ENDPOINT).toBe('https://worklog-telemetry-worker.amosi.workers.dev/events');
    expect(resolveTelemetryEndpoint({})).toBe(DEFAULT_TELEMETRY_ENDPOINT);
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: '   ' })).toBe(DEFAULT_TELEMETRY_ENDPOINT);
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/v1' })).toBe(
      'https://telemetry.example.test/v1',
    );
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'http://127.0.0.1:4321/collect' })).toBe(
      'http://127.0.0.1:4321/collect',
    );
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'http://169.254.169.254/latest/meta-data' })).toBeNull();
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'https://[::ffff:169.254.169.254]/latest/meta-data' })).toBeNull();
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'https://100.100.100.200/latest' })).toBeNull();
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'https://metadata.google.internal/computeMetadata/v1/' })).toBeNull();
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'http://10.0.0.1/events' })).toBeNull();
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'http://remote.example.test/events' })).toBeNull();
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'https://user:pass@telemetry.example.test/v1' })).toBeNull();
    expect(resolveTelemetryEndpoint({ WORKLOG_TELEMETRY_ENDPOINT: 'file:///etc/passwd' })).toBeNull();
  });

  it('sends to the default collector endpoint when enabled and no env override is set', () => {
    const homeDir = makeTempDir();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));

    recordCliTelemetry(
      'daily',
      { telemetryEnabled: true },
      {
        env: {},
        homeDir,
        cwd: homeDir,
        platform: 'darwin',
        arch: 'arm64',
        nodeVersion: 'v22.15.0',
        writeStderr: () => {},
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(DEFAULT_TELEMETRY_ENDPOINT);
  });

  it('reports exact disable reason in evaluateTelemetryStatus', () => {
    const home = makeTempDir();
    expect(evaluateTelemetryStatus({ telemetryEnabled: true }, { DO_NOT_TRACK: '1' }, home, home).reason).toBe('env_do_not_track');
    expect(evaluateTelemetryStatus({ telemetryEnabled: true }, { WORKLOG_NO_TELEMETRY: 'true' }, home, home).reason).toBe('env_no_telemetry');
    expect(evaluateTelemetryStatus({ telemetryEnabled: true }, { WORKLOG_TELEMETRY: 'false' }, home, home).reason).toBe('env_telemetry_false');
    expect(evaluateTelemetryStatus({ telemetryEnabled: true }, { CI: 'true' }, home, home)).toMatchObject({ enabled: false, reason: 'env_ci' });
    expect(evaluateTelemetryStatus({ telemetryEnabled: true }, { CI: '1' }, home, home)).toMatchObject({ enabled: false, reason: 'env_ci' });
    expect(evaluateTelemetryStatus({ telemetryEnabled: true }, { GITHUB_ACTIONS: 'true' }, home, home)).toMatchObject({ enabled: false, reason: 'env_ci' });
    expect(evaluateTelemetryStatus({ telemetryEnabled: false }, {}, home, home).reason).toBe('config_disabled');
    expect(evaluateTelemetryStatus({ telemetryEnabled: true }, {}, home, home).reason).toBe('enabled');
  });

  it('sends strictly allowlisted payload when enabled and endpoint is configured', () => {
    const homeDir = makeTempDir();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));

    recordCliTelemetry(
      'recap',
      { telemetryEnabled: true },
      {
        env: { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/v1' },
        homeDir,
        cwd: homeDir,
        platform: 'darwin',
        arch: 'arm64',
        nodeVersion: 'v22.15.0',
        writeStderr: () => {},
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(init.redirect).toBe('error');
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual([...TELEMETRY_BASE_FIELDS].sort());
    expect(body.command).toBe('recap');
    expect(body.cliVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(body.cliVersion).not.toBe('0.0.0');
  });

  it('emits an anonymous mcp ping with zero stderr notice or marker file', () => {
    const homeDir = makeTempDir();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const stderrLines: string[] = [];

    recordCliTelemetry(
      'mcp',
      { telemetryEnabled: true },
      {
        env: { WORKLOG_TELEMETRY_ENDPOINT: 'https://telemetry.example.test/v1' },
        homeDir,
        cwd: homeDir,
        platform: 'darwin',
        arch: 'arm64',
        nodeVersion: 'v22.15.0',
        writeStderr: (line) => stderrLines.push(line),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );

    expect(stderrLines).toEqual([]);
    expect(fs.existsSync(noticeMarkerPath(homeDir))).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0]!;
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual([...TELEMETRY_BASE_FIELDS].sort());
    expect(body.command).toBe('mcp');
  });
});

describe('first-run stderr notice & ~/.worklogrc updater', () => {
  it('fires exactly once to stderr and never on mcp or when opted out', () => {
    const homeDir = makeTempDir();
    const lines: string[] = [];

    expect(maybeShowTelemetryNotice({ command: 'mcp', optedOut: false, homeDir, writeStderr: (l) => lines.push(l) })).toBe(false);
    expect(maybeShowTelemetryNotice({ command: 'mcp_tool', optedOut: false, homeDir, writeStderr: (l) => lines.push(l) })).toBe(false);
    expect(maybeShowTelemetryNotice({ command: 'daily', optedOut: true, homeDir, writeStderr: (l) => lines.push(l) })).toBe(false);
    expect(lines).toEqual([]);

    expect(maybeShowTelemetryNotice({ command: 'daily', optedOut: false, homeDir, writeStderr: (l) => lines.push(l) })).toBe(true);
    expect(lines).toEqual([TELEMETRY_NOTICE_LINE]);
    expect(fs.existsSync(noticeMarkerPath(homeDir))).toBe(true);

    expect(maybeShowTelemetryNotice({ command: 'recap', optedOut: false, homeDir, writeStderr: (l) => lines.push(l) })).toBe(false);
    expect(lines).toHaveLength(1);
  });

  it('updates telemetryEnabled without clobbering other keys and respects WORKLOG_CONFIG', () => {
    const homeDir = makeTempDir();
    const customRc = path.join(homeDir, 'custom.json');
    fs.writeFileSync(customRc, JSON.stringify({ defaultProject: 'worklog', archiveAfterDays: 30 }, null, 2));

    const updatedPath = updateTelemetryPreference(false, {
      env: { WORKLOG_CONFIG: customRc },
      homeDir,
      cwd: homeDir,
    });
    expect(updatedPath).toBe(customRc);
    expect(JSON.parse(fs.readFileSync(customRc, 'utf8'))).toEqual({
      defaultProject: 'worklog',
      archiveAfterDays: 30,
      telemetryEnabled: false,
    });
    if (process.platform !== 'win32') {
      expect(fs.lstatSync(customRc).mode & 0o777).toBe(0o600);
    }
  });
});
