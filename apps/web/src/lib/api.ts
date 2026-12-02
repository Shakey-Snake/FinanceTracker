import {
  accountSchema,
  healthResponseSchema,
  syncLogEntrySchema,
  syncStatusSchema,
  type Account,
  type HealthResponse,
  type SyncLogEntry,
  type SyncStatus,
} from '@finance/shared';
import { z } from 'zod';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(message);
  }
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: { Accept: 'application/json', ...init?.headers },
  });
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const msg =
      (body as { error?: string } | undefined)?.error ?? `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, msg, body);
  }
  return body;
}

export const api = {
  health: async (): Promise<HealthResponse> => healthResponseSchema.parse(await request('/health')),

  syncStatus: async (): Promise<SyncStatus> =>
    syncStatusSchema.parse(await request('/sync/status')),

  accounts: async (): Promise<Account[]> =>
    z.array(accountSchema).parse(await request('/accounts')),

  /** Resolves with the log entry even when the sync failed upstream (HTTP 502). */
  sync: async (refresh = false): Promise<SyncLogEntry> => {
    try {
      return syncLogEntrySchema.parse(
        await request('/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh }),
        }),
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 502) {
        return syncLogEntrySchema.parse(err.body);
      }
      throw err;
    }
  },
};
