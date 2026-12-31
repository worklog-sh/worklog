import {
  SyncError,
  SyncPairCodeResponseSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  type SyncFetch,
  type SyncPairCodeResponse,
  type SyncPullResponse,
  type SyncPushPayload,
  type SyncPushResponse,
} from './types.js';

export const SYNC_REQUEST_TIMEOUT_MS = 15_000;
export const MAX_SYNC_RESPONSE_BYTES = 16 * 1024 * 1024;

export type SyncClient = {
  push(payload: SyncPushPayload): Promise<SyncPushResponse>;
  pull(after: number, limit: number): Promise<SyncPullResponse>;
  createPairCode(): Promise<SyncPairCodeResponse>;
};

const mapHttpStatusError = (status: number): SyncError => {
  if (status === 401 || status === 403) {
    return new SyncError('Sync authentication failed. Verify your syncToken.', 'SYNC_AUTH');
  }
  if (status === 413) {
    return new SyncError('Sync batch exceeded the server body size limit.', 'SYNC_PAYLOAD_TOO_LARGE');
  }
  if (status === 429) {
    return new SyncError('Sync quota or rate limit exceeded on the server.', 'SYNC_QUOTA');
  }
  return new SyncError(`Sync server rejected the request (HTTP ${status}).`, 'SYNC_HTTP');
};

const readBoundedJson = async (response: Response, maxBytes: number): Promise<unknown> => {
  const rawLength = response.headers.get('content-length');
  if (rawLength !== null && /^\d+$/.test(rawLength.trim()) && Number(rawLength.trim()) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new SyncError('Sync server response exceeded the maximum allowed size.', 'SYNC_PROTOCOL');
  }
  if (response.body === null) {
    throw new SyncError('Sync server returned an empty response.', 'SYNC_PROTOCOL');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new SyncError('Sync server response exceeded the maximum allowed size.', 'SYNC_PROTOCOL');
      }
      chunks.push(value);
    }
  } catch (cause) {
    if (cause instanceof SyncError) {
      throw cause;
    }
    const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
    throw new SyncError(
      timedOut ? 'Sync request timed out.' : 'Unable to read response from the sync server.',
      'SYNC_NETWORK',
      { cause },
    );
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    combined.set(part, offset);
    offset += part.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(combined));
  } catch (cause) {
    throw new SyncError('Sync server returned invalid JSON.', 'SYNC_PROTOCOL', { cause });
  }
};

export const createSyncClient = (options: {
  readonly syncUrl: string;
  readonly syncToken: string;
  readonly fetchImpl?: SyncFetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}): SyncClient => {
  const timeoutMs = options.timeoutMs ?? SYNC_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new SyncError('Sync timeout must be a positive integer.', 'SYNC_PROTOCOL');
  }
  const maxResponseBytes = options.maxResponseBytes ?? MAX_SYNC_RESPONSE_BYTES;
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = options.syncUrl.replace(/\/+$/, '');
  const authHeader = `Bearer ${options.syncToken}`;

  const request = async (url: string, init: RequestInit, notFoundMessage?: string): Promise<Response> => {
    let response: Response;
    try {
      response = await fetchFn(url, {
        ...init,
        redirect: 'error',
        headers: {
          ...init.headers,
          authorization: authHeader,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
      throw new SyncError(
        timedOut ? 'Sync request timed out.' : 'Unable to reach the sync server.',
        'SYNC_NETWORK',
        { cause },
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 404 && notFoundMessage !== undefined) {
        throw new SyncError(notFoundMessage, 'SYNC_HTTP');
      }
      throw mapHttpStatusError(response.status);
    }
    return response;
  };

  return {
    async push(payload) {
      const response = await request(`${baseUrl}/v1/sync/push`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const parsed = SyncPushResponseSchema.safeParse(await readBoundedJson(response, maxResponseBytes));
      if (!parsed.success) {
        throw new SyncError('Sync server returned an unexpected push response.', 'SYNC_PROTOCOL');
      }
      return parsed.data;
    },

    async pull(after, limit) {
      const params = new URLSearchParams({ after: String(after), limit: String(limit) });
      const response = await request(`${baseUrl}/v1/sync/pull?${params.toString()}`, {
        method: 'GET',
      });
      const parsed = SyncPullResponseSchema.safeParse(await readBoundedJson(response, maxResponseBytes));
      if (!parsed.success) {
        throw new SyncError('Sync server returned an unexpected pull response.', 'SYNC_PROTOCOL');
      }
      return parsed.data;
    },

    async createPairCode() {
      const response = await request(
        `${baseUrl}/v1/sync/pair-code`,
        { method: 'POST' },
        'Sync server does not support pairing codes yet. Update your worklog-sync server.',
      );
      const parsed = SyncPairCodeResponseSchema.safeParse(await readBoundedJson(response, maxResponseBytes));
      if (!parsed.success) {
        throw new SyncError('Sync server returned an unexpected pairing code response.', 'SYNC_PROTOCOL');
      }
      return parsed.data;
    },
  };
};
