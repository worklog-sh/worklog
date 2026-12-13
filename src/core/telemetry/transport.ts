import { TELEMETRY_TIMEOUT_MS } from './constants.js';
import { isSafeTelemetryEndpoint } from './opt-out.js';
import type { TelemetryPayload } from './payload.js';

export type TelemetryFetch = typeof fetch;

export type SendTelemetryOptions = {
  readonly endpoint: string;
  readonly payload: TelemetryPayload;
  readonly timeoutMs?: number;
  readonly fetchImpl?: TelemetryFetch;
};

const MAX_TIMEOUT_MS = 499;

/** Fire-and-forget POST with <500ms timeout; swallows all network and HTTP errors. */
export const sendTelemetry = async (options: SendTelemetryOptions): Promise<void> => {
  const endpoint = options.endpoint.trim();
  if (!isSafeTelemetryEndpoint(endpoint)) {
    return;
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return;
  }

  const rawTimeout = options.timeoutMs ?? TELEMETRY_TIMEOUT_MS;
  const finiteTimeout = Number.isFinite(rawTimeout) ? rawTimeout : TELEMETRY_TIMEOUT_MS;
  const timeoutMs = Math.max(1, Math.min(finiteTimeout, MAX_TIMEOUT_MS));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref();
  }

  try {
    await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(options.payload),
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    // Telemetry is best-effort and must never fail or delay CLI commands.
  } finally {
    clearTimeout(timer);
  }
};
