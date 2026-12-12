import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import type { Category, Rule, Tag, Transaction } from '@finance/shared';
import App from '@/App';

export interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

type Handler = (call: Call) => { status?: number; body: unknown } | unknown;

/**
 * Routes `fetch('/api/...')` to handlers keyed by "METHOD /path" (query string ignored).
 * A handler may return a raw body or { status, body }. Records every call.
 */
export function mockApi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const call: Call = {
      method,
      path: url.pathname,
      query: url.searchParams,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const handler = routes[`${method} ${url.pathname.replace(/^\/api/, '')}`];
    if (!handler) return new Response('{"error":"no mock"}', { status: 404 });
    const out = handler(call) as { status?: number; body?: unknown } | undefined;
    const wrapped =
      out &&
      typeof out === 'object' &&
      'body' in out &&
      Object.keys(out).every((k) => k === 'body' || k === 'status')
        ? out
        : { body: out };
    return new Response(wrapped.body === undefined ? null : JSON.stringify(wrapped.body), {
      status: wrapped.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    calls,
    fetchMock,
    find: (method: string, path: string) =>
      calls.filter((c) => c.method === method && c.path === `/api${path}`),
  };
}

export function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// --- fixtures ---------------------------------------------------------------

export function category(overrides: Partial<Category> & Pick<Category, 'id' | 'name'>): Category {
  return {
    parentId: null,
    type: 'expense',
    colour: '#ea580c',
    icon: null,
    systemKey: null,
    sortOrder: overrides.id,
    transactionCount: 0,
    ruleCount: 0,
    ...overrides,
  };
}

export const categoriesFixture: Category[] = [
  category({ id: 1, name: 'Food & drink' }),
  category({ id: 2, name: 'Groceries', parentId: 1, transactionCount: 2 }),
  category({ id: 3, name: 'Eating out', parentId: 1 }),
  category({ id: 10, name: 'Income', type: 'income', colour: '#16a34a' }),
  category({ id: 11, name: 'Salary & wages', parentId: 10, type: 'income', colour: '#16a34a' }),
];

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Pacific/Auckland',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());

export function transaction(
  overrides: Partial<Transaction> & Pick<Transaction, 'id'>,
): Transaction {
  return {
    date: `${today}T00:00:00.000Z`,
    postedOn: today,
    description: `TXN ${overrides.id}`,
    merchant: null,
    amountCents: -1000,
    balanceAfterCents: null,
    type: 'EFTPOS',
    isPending: false,
    isTransfer: false,
    transferSource: null,
    transferPairId: null,
    notes: null,
    akahuCategory: null,
    accountId: 1,
    accountName: 'Everyday',
    categoryId: null,
    categorySource: null,
    categoryRuleId: null,
    tagIds: [],
    ...overrides,
  };
}

export const transactionsFixture: Transaction[] = [
  transaction({
    id: 1,
    description: 'COUNTDOWN PONSONBY',
    merchant: 'Countdown',
    amountCents: -4520,
    categoryId: 2,
    categorySource: 'akahu',
  }),
  transaction({ id: 2, description: 'Z ENERGY NEWMARKET', amountCents: -1200 }),
  transaction({
    id: 3,
    description: 'ACME LTD SALARY',
    amountCents: 320000,
    postedOn: '2026-11-01',
  }),
];

export function rule(overrides: Partial<Rule> & Pick<Rule, 'id'>): Rule {
  return {
    priority: overrides.id * 10,
    matchField: 'description',
    matchType: 'contains',
    matchValue: 'countdown',
    amountMinCents: null,
    amountMaxCents: null,
    categoryId: 2,
    isActive: true,
    matchCount: 0,
    ...overrides,
  };
}

export const tagsFixture: Tag[] = [
  { id: 1, name: 'Holiday', colour: '#0ea5e9', transactionCount: 1 },
  { id: 2, name: 'Work', colour: '#f97316', transactionCount: 0 },
];

export function thisMonthNz() {
  return today.slice(0, 7);
}

export function emptyBudgetMonth(month: string) {
  return {
    month,
    plan: { id: 1, name: 'Standard', isDefault: true },
    planChosen: false,
    plans: [{ id: 1, name: 'Standard', isDefault: true, budgetCount: 0 }],
    incomeReceivedCents: 0,
    incomeStillDueCents: 0,
    estimatedIncomeCents: 0,
    incomeEstimateBasis: 'recurring' as const,
    elapsed: 0.5,
    budgets: [],
    totalAvailableCents: 0,
    totalSpentCents: 0,
    unbudgetedSpentCents: 0,
    totalBudgetCents: null as number | null,
    allocatedCents: 0,
    totalMonthSpentCents: 0,
    spendByCategory: {} as Record<string, number>,
    upcomingBillsCents: 0,
    projectedMonthSpendCents: 0,
    dailyVariableSpendCents: 0,
  };
}

/** Routes every page needs so it renders without 404 noise. */
export function baseRoutes(): Record<string, Handler> {
  return {
    'GET /health': () => ({
      status: 'ok',
      version: '0.1.0',
      uptimeSeconds: 1,
      database: 'ok',
      akahuConfigured: true,
      time: new Date().toISOString(),
    }),
    'GET /sync/status': () => ({
      configured: true,
      running: false,
      needsReconnect: false,
      schedule: null,
      lastSuccessAt: null,
      recent: [],
    }),
    'GET /accounts': () => [],
    'GET /categories': () => categoriesFixture,
    'GET /rules': () => [],
    'GET /tags': () => tagsFixture,
    'GET /recurring': () => [],
    'GET /recurring/suggestions': () => [],
    'GET /recurring/upcoming': () => [],
    'GET /auth/status': () => ({ authenticated: true, pinSet: true, lockedUntil: null }),
    'GET /budgets': ({ query }) => emptyBudgetMonth(query.get('month') ?? thisMonthNz()),
    'GET /dashboard': () => ({
      month: thisMonthNz(),
      incomeCents: 0,
      spendingCents: 0,
      budgets: emptyBudgetMonth(thisMonthNz()),
      recent: [],
      uncategorisedCount: 0,
    }),
    'GET /transactions': () => ({
      items: transactionsFixture,
      nextCursor: null,
      total: transactionsFixture.length,
      sumCents: transactionsFixture.reduce((s, t) => s + t.amountCents, 0),
    }),
  };
}
