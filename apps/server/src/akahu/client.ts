import type { SyncErrorCode } from '@finance/shared';
import type { z } from 'zod';
import {
  akahuAccountSchema,
  akahuPendingTransactionSchema,
  akahuTransactionSchema,
  listResponse,
  pagedResponse,
  type AkahuAccount,
  type AkahuPendingTransaction,
  type AkahuTransaction,
} from './types';

export class AkahuError extends Error {
  constructor(
    message: string,
    public readonly code: SyncErrorCode,
    public readonly status?: number,
    /** Server-requested delay before retrying (from Retry-After). */
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'AkahuError';
  }
}

/** Token invalid/revoked or the bank connection needs re-authorising in Akahu. */
export class AkahuAuthError extends AkahuError {
  constructor(message: string, status: number) {
    super(message, 'AKAHU_AUTH', status);
    this.name = 'AkahuAuthError';
  }
}

export interface AkahuClientOptions {
  appToken: string;
  userToken: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Retries after the first attempt for 429 / 5xx / network errors. */
  maxRetries?: number;
  timeoutMs?: number;
}

export interface TransactionQuery {
  /** Exclusive lower bound (ISO). */
  start?: string;
  /** Inclusive upper bound (ISO). */
  end?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const MAX_PAGES = 1000; // ~100k transactions; guards against a cursor loop.

export class AkahuClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;

  constructor(private readonly opts: AkahuClientOptions) {
    this.baseUrl = (opts.baseUrl ?? 'https://api.akahu.io/v1').replace(/\/$/, '');
    this.fetchImpl = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? defaultSleep;
    this.maxRetries = opts.maxRetries ?? 3;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  async getAccounts(): Promise<AkahuAccount[]> {
    const body = await this.request('GET', '/accounts', listResponse(akahuAccountSchema));
    return body.items;
  }

  /** Fetches every page of settled transactions in the window. */
  async getTransactions(query: TransactionQuery = {}): Promise<AkahuTransaction[]> {
    const all: AkahuTransaction[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      // Akahu requires the same start/end on every page request.
      const params = new URLSearchParams();
      if (query.start) params.set('start', query.start);
      if (query.end) params.set('end', query.end);
      if (cursor) params.set('cursor', cursor);
      const qs = params.toString();
      const body = await this.request(
        'GET',
        `/transactions${qs ? `?${qs}` : ''}`,
        pagedResponse(akahuTransactionSchema),
      );
      all.push(...body.items);
      cursor = body.cursor?.next ?? null;
      if (!cursor) return all;
    }
    throw new AkahuError('Transaction pagination exceeded the page limit', 'AKAHU_ERROR');
  }

  async getPendingTransactions(): Promise<AkahuPendingTransaction[]> {
    const body = await this.request(
      'GET',
      '/transactions/pending',
      listResponse(akahuPendingTransactionSchema),
    );
    return body.items;
  }

  /** Asks Akahu to re-pull from the bank. Asynchronous on Akahu's side. */
  async refresh(): Promise<void> {
    await this.request('POST', '/refresh', null);
  }

  private async request<S extends z.ZodTypeAny>(
    method: 'GET' | 'POST',
    path: string,
    schema: S | null,
  ): Promise<z.infer<S>> {
    const url = `${this.baseUrl}${path}`;
    let lastError: AkahuError | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0 && lastError) {
        await this.sleep(this.backoffMs(attempt, lastError));
      }

      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.opts.userToken}`,
            'X-Akahu-Id': this.opts.appToken,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        lastError = new AkahuError(
          `Network error calling Akahu ${method} ${path}: ${(err as Error).message}`,
          'NETWORK',
        );
        continue;
      }

      if (res.ok) {
        const json: unknown = await res.json();
        if (!schema) return json as z.infer<S>;
        const parsed = schema.safeParse(json);
        if (!parsed.success) {
          throw new AkahuError(
            `Unexpected Akahu response for ${method} ${path}: ${parsed.error.issues[0]?.message ?? 'invalid'}`,
            'AKAHU_ERROR',
            res.status,
          );
        }
        return parsed.data;
      }

      const message = await this.errorMessage(res);
      if (res.status === 401 || res.status === 403) {
        throw new AkahuAuthError(
          `Akahu rejected the credentials (${res.status}): ${message}. Reconnect in Akahu or check your tokens.`,
          res.status,
        );
      }
      if (res.status === 429 || res.status >= 500) {
        lastError = new AkahuError(
          `Akahu ${method} ${path} failed (${res.status}): ${message}`,
          res.status === 429 ? 'AKAHU_RATE_LIMIT' : 'AKAHU_ERROR',
          res.status,
          parseRetryAfter(res.headers.get('retry-after')),
        );
        continue;
      }
      throw new AkahuError(
        `Akahu ${method} ${path} failed (${res.status}): ${message}`,
        'AKAHU_ERROR',
        res.status,
      );
    }

    throw lastError ?? new AkahuError('Akahu request failed', 'AKAHU_ERROR');
  }

  private backoffMs(attempt: number, err: AkahuError): number {
    if (err.retryAfterMs !== undefined) return Math.min(err.retryAfterMs, 60_000);
    return Math.min(500 * 2 ** (attempt - 1), 8_000);
  }

  private async errorMessage(res: Response): Promise<string> {
    try {
      const body = (await res.json()) as { message?: unknown };
      if (typeof body.message === 'string') return body.message;
    } catch {
      // not JSON
    }
    return res.statusText || 'request failed';
  }
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
