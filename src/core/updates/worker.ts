import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeUpdateCache } from './cache.js';
import { isValidPackageName, isValidSemver } from './semver.js';
import { MAX_RESPONSE_BYTES, type WorkerPayload } from './types.js';

const LOCAL_HTTP_HOSTS = new Set(['127.0.0.1', 'localhost']);

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const parsePayload = (raw: string): WorkerPayload | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const { packageName, registryBaseUrl, cachePath, timeoutMs } = parsed;
  if (
    !isValidPackageName(packageName) ||
    typeof registryBaseUrl !== 'string' ||
    registryBaseUrl.trim() === '' ||
    typeof cachePath !== 'string' ||
    cachePath.trim() === '' ||
    typeof timeoutMs !== 'number' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  ) {
    return null;
  }
  return {
    packageName,
    registryBaseUrl: registryBaseUrl.trim(),
    cachePath,
    timeoutMs,
  };
};

/** Validates and constructs the npm registry `/latest` URL (HTTPS required outside loopback). */
export const buildRegistryUrl = (registryBaseUrl: string, packageName: string): string | null => {
  if (!isValidPackageName(packageName)) {
    return null;
  }
  const trimmedBase = registryBaseUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(`${trimmedBase}/${packageName}/latest`);
  } catch {
    return null;
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    return null;
  }
  const allowedHttp = parsed.protocol === 'http:' && LOCAL_HTTP_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== 'https:' && !allowedHttp) {
    return null;
  }
  return parsed.toString();
};

const readBodyWithLimit = async (response: Response, maxBytes: number): Promise<string | null> => {
  const headerLength = response.headers.get('content-length');
  if (headerLength !== null) {
    const declared = Number(headerLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      return null;
    }
  }
  if (response.body === null) {
    return null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value !== undefined) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
};

export type RunUpdateWorkerOptions = {
  readonly fetchImpl?: typeof fetch;
  readonly now?: number;
};

/** Fetches the latest package version and merges it into the local cache; never throws or logs. */
export const runUpdateWorker = async (
  rawPayload: string,
  options: RunUpdateWorkerOptions = {},
): Promise<void> => {
  try {
    const payload = parsePayload(rawPayload);
    if (payload === null) {
      return;
    }
    const targetUrl = buildRegistryUrl(payload.registryBaseUrl, payload.packageName);
    if (targetUrl === null) {
      return;
    }

    const fetchFn = options.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), payload.timeoutMs);
    let text: string | null;
    try {
      const response = await fetchFn(targetUrl, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        await response.body?.cancel();
        return;
      }
      text = await readBodyWithLimit(response, MAX_RESPONSE_BYTES);
    } finally {
      clearTimeout(timer);
    }

    if (text === null) {
      return;
    }

    const body: unknown = JSON.parse(text);
    if (!isRecord(body) || !isValidSemver(body.version)) {
      return;
    }

    const latestVersion = body.version;
    const checkedAt = options.now ?? Date.now();
    mergeUpdateCache(payload.cachePath, () => ({
      lastCheckedAt: checkedAt,
      lastAttemptAt: checkedAt,
      latestVersion,
    }));
  } catch {
    // Background worker must remain completely silent and exit 0 on any failure.
  }
};

const isDirectEntrypoint = (): boolean => {
  const invoked = process.argv[1];
  if (invoked === undefined || invoked === '') {
    return false;
  }
  try {
    const currentFile = fileURLToPath(import.meta.url);
    return fs.realpathSync(invoked) === fs.realpathSync(currentFile);
  } catch {
    return path.resolve(invoked) === path.resolve(fileURLToPath(import.meta.url));
  }
};

if (isDirectEntrypoint()) {
  runUpdateWorker(process.argv[2] ?? '').finally(() => {
    process.exitCode = 0;
  });
}
