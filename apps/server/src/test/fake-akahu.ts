import { AkahuClient } from '../akahu/client';

type Json = Record<string, unknown>;

export interface FakeAkahuState {
  accounts: Json[];
  transactions: Json[];
  pending: Json[];
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
}

/**
 * In-memory stand-in for the Akahu API. Mimics: cursor pagination (small pages so tests
 * exercise paging), start-exclusive / end-inclusive date filtering, and the response envelope.
 */
export class FakeAkahu {
  state: FakeAkahuState = { accounts: [], transactions: [], pending: [] };
  requests: RecordedRequest[] = [];
  pageSize = 2;
  /** Queue of forced responses, consumed one per request before normal handling. */
  failures: Array<{ status: number; body?: Json; headers?: Record<string, string> } | 'network'> =
    [];

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v1/, '');
    const method = init?.method ?? 'GET';
    this.requests.push({
      method,
      path,
      query: url.searchParams,
      headers: new Headers(init?.headers),
    });

    const failure = this.failures.shift();
    if (failure === 'network') throw new TypeError('fetch failed');
    if (failure) return json(failure.status, failure.body ?? { success: false }, failure.headers);

    if (method === 'GET' && path === '/accounts') {
      return json(200, { success: true, items: this.state.accounts });
    }
    if (method === 'GET' && path === '/transactions/pending') {
      return json(200, { success: true, items: this.state.pending });
    }
    if (method === 'GET' && path === '/transactions') {
      const start = url.searchParams.get('start');
      const end = url.searchParams.get('end');
      const filtered = this.state.transactions
        .filter((t) => !start || Date.parse(String(t.date)) > Date.parse(start))
        .filter((t) => !end || Date.parse(String(t.date)) <= Date.parse(end))
        .sort((a, b) => Date.parse(String(b.date)) - Date.parse(String(a.date)));
      const offset = Number(url.searchParams.get('cursor') ?? 0);
      const page = filtered.slice(offset, offset + this.pageSize);
      const next = offset + this.pageSize < filtered.length ? String(offset + this.pageSize) : null;
      return json(200, { success: true, items: page, cursor: { next } });
    }
    if (method === 'POST' && path === '/refresh') {
      return json(200, { success: true });
    }
    return json(404, { success: false, message: 'Not found' });
  };

  client(): AkahuClient {
    return new AkahuClient({
      appToken: 'app_test',
      userToken: 'user_test',
      fetch: this.fetch,
      sleep: async () => {},
    });
  }

  count(path: string): number {
    return this.requests.filter((r) => r.path === path).length;
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

// --- fixtures ---------------------------------------------------------------

export function account(id: string, overrides: Json = {}): Json {
  return {
    _id: id,
    _credentials: 'creds_1',
    connection: { _id: 'conn_asb', name: 'ASB' },
    name: `Account ${id}`,
    formatted_account: '12-3456-0000000-00',
    status: 'ACTIVE',
    type: 'CHECKING',
    balance: { currency: 'NZD', current: 1234.56, available: 1200 },
    refreshed: { balance: '2026-12-01T00:00:00.000Z', transactions: '2026-12-01T00:00:00.000Z' },
    ...overrides,
  };
}

export function txn(id: string, accountId: string, date: string, amount: number, extra: Json = {}) {
  return {
    _id: id,
    _account: accountId,
    _connection: 'conn_asb',
    created_at: date,
    updated_at: date,
    date,
    description: `TXN ${id}`,
    amount,
    balance: 1000,
    type: amount < 0 ? 'EFTPOS' : 'CREDIT',
    ...extra,
  };
}

export function pendingTxn(accountId: string, date: string, amount: number, description: string) {
  return {
    _account: accountId,
    _connection: 'conn_asb',
    date,
    description,
    amount,
    type: 'DEBIT',
    updated_at: date,
  };
}
