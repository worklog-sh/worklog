import {
  SyncError,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  type SyncFetch,
  type SyncPullResponse,
  type SyncPushPayload,
  type SyncPushResponse,
} from './types.js';

export const SYNC_REQUEST_TIMEOUT_MS = 15_000;

export type SyncClient = {
  push(payload: SyncPushPayload): Promise<SyncPushResponse>;
  pull(after: number, limit: number): Promise<SyncPullResponse>;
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

const parseJsonSafe = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch (cause) {
    throw new SyncError('Sync server returned invalid JSON.', 'SYNC_PROTOCOL', { cause });
  }
};

export const createSyncClient = (options: {
  readonly syncUrl: string;
  readonly syncToken: string;
  readonly fetchImpl?: SyncFetch;
  readonly timeoutMs?: number;
}): SyncClient => {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? SYNC_REQUEST_TIMEOUT_MS;
  const baseUrl = options.syncUrl.replace(/\/+$/, '');
  const authHeader = `Bearer ${options.syncToken}`;

  const request = async (url: string, init: RequestInit): Promise<Response> => {
    let response: Response;
    try {
      response = await fetchFn(url, {
        ...init,
        headers: {
          ...init.headers,
          authorization: authHeader,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      throw new SyncError('Unable to reach the sync server.', 'SYNC_NETWORK', { cause });
    }
    if (!response.ok) {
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
      const parsed = SyncPushResponseSchema.safeParse(await parseJsonSafe(response));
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
      const parsed = SyncPullResponseSchema.safeParse(await parseJsonSafe(response));
      if (!parsed.success) {
        throw new SyncError('Sync server returned an unexpected pull response.', 'SYNC_PROTOCOL');
      }
      return parsed.data;
    },
  };
};
