import {
  CSRF_HEADER,
  CSRF_VALUE,
  accountInfoSchema,
  accountSchema,
  applyRulesResultSchema,
  authStatusSchema,
  budgetMonthSchema,
  budgetPlanSchema,
  budgetSuggestionsSchema,
  budgetStatusSchema,
  dashboardSchema,
  forecastSchema,
  pushConfigSchema,
  pushResultSchema,
  netWorthSchema,
  reportsSchema,
  recurringSchema,
  recurringSuggestionSchema,
  transferDetectResultSchema,
  upcomingItemSchema,
  categorySchema,
  healthResponseSchema,
  ruleSchema,
  rulePreviewSchema,
  syncLogEntrySchema,
  syncStatusSchema,
  tagSchema,
  transactionPageSchema,
  transactionSchema,
  type Account,
  type AccountInfo,
  type AkahuTokens,
  type ApplyRulesResult,
  type AuthStatus,
  type BudgetInput,
  type BudgetMonth,
  type BudgetPlan,
  type BudgetPlanInput,
  type BudgetPlanUpdate,
  type BudgetSuggestions,
  type BudgetStatus,
  type BudgetUpdate,
  type Dashboard,
  type Forecast,
  type PushConfig,
  type PushPrefs,
  type PushSubscribe,
  type NetWorth,
  type Reports,
  type Recurring,
  type RecurringInput,
  type RecurringSuggestion,
  type RecurringUpdate,
  type TransferDetectResult,
  type UpcomingItem,
  type BulkUpdateTransactions,
  type Category,
  type CreateCategory,
  type CreateTag,
  type HealthResponse,
  type Rule,
  type RuleInput,
  type RulePreview,
  type RuleUpdate,
  type SyncLogEntry,
  type SyncStatus,
  type Tag,
  type Transaction,
  type TransactionPage,
  type TransactionQuery,
  type UpdateCategory,
  type UpdateTag,
  type UpdateTransaction,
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

/** Fired when the server says the session is gone, so the app can show the PIN screen. */
export const AUTH_REQUIRED_EVENT = 'finance:auth-required';

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...init,
    // The CSRF header goes on every call; the server requires it on anything that changes data.
    headers: { Accept: 'application/json', [CSRF_HEADER]: CSRF_VALUE, ...init?.headers },
  });
  const body: unknown = await res.json().catch(() => undefined);
  if (res.status === 401 && !path.startsWith('/auth/')) {
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  }
  if (!res.ok) {
    const msg =
      (body as { error?: string } | undefined)?.error ?? `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, msg, body);
  }
  return body;
}

function send(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown) {
  return request(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function queryString(params: Record<string, string | number | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

export const api = {
  // Auth
  authStatus: async (): Promise<AuthStatus> =>
    authStatusSchema.parse(await request('/auth/status')),
  /** `name` is needed once more than one person uses the app. */
  login: async (pin: string, name?: string) => {
    await send('POST', '/auth/login', name ? { name, pin } : { pin });
  },
  /** Who's signed in, and their Akahu connection (404 when sign-in is turned off). */
  account: async (): Promise<AccountInfo> => accountInfoSchema.parse(await request('/account')),
  saveAkahuTokens: async (tokens: AkahuTokens): Promise<AccountInfo> =>
    accountInfoSchema.parse(await send('PUT', '/account/akahu', tokens)),
  disconnectAkahu: async (): Promise<AccountInfo> =>
    accountInfoSchema.parse(await send('DELETE', '/account/akahu')),
  logout: async () => {
    await send('POST', '/auth/logout');
  },

  // Dashboard & budgets
  dashboard: async (month?: string): Promise<Dashboard> =>
    dashboardSchema.parse(await request(`/dashboard${queryString({ month })}`)),
  budgets: async (month?: string): Promise<BudgetMonth> =>
    budgetMonthSchema.parse(await request(`/budgets${queryString({ month })}`)),
  createBudget: async (body: BudgetInput): Promise<BudgetStatus> =>
    budgetStatusSchema.parse(await send('POST', '/budgets', body)),
  updateBudget: async (id: number, body: BudgetUpdate): Promise<BudgetStatus> =>
    budgetStatusSchema.parse(await send('PATCH', `/budgets/${id}`, body)),
  createBudgetPlan: async (body: BudgetPlanInput): Promise<BudgetPlan> =>
    budgetPlanSchema.parse(await send('POST', '/budgets/plans', body)),
  updateBudgetPlan: async (id: number, body: BudgetPlanUpdate): Promise<BudgetPlan> =>
    budgetPlanSchema.parse(await send('PATCH', `/budgets/plans/${id}`, body)),
  deleteBudgetPlan: async (id: number) => {
    await send('DELETE', `/budgets/plans/${id}`);
  },
  /** Choose the plan a month uses (null = the default plan). */
  setMonthPlan: async (month: string, planId: number | null): Promise<BudgetMonth> =>
    budgetMonthSchema.parse(await send('PUT', '/budgets/plan-month', { month, planId })),
  deleteBudget: async (id: number) => {
    await send('DELETE', `/budgets/${id}`);
  },

  health: async (): Promise<HealthResponse> => healthResponseSchema.parse(await request('/health')),

  syncStatus: async (): Promise<SyncStatus> =>
    syncStatusSchema.parse(await request('/sync/status')),

  accounts: async (): Promise<Account[]> =>
    z.array(accountSchema).parse(await request('/accounts')),

  /** Resolves with the log entry even when the sync failed upstream (HTTP 502). */
  sync: async (refresh = false): Promise<SyncLogEntry> => {
    try {
      return syncLogEntrySchema.parse(await send('POST', '/sync', { refresh }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 502) {
        return syncLogEntrySchema.parse(err.body);
      }
      throw err;
    }
  },

  // Transactions
  transactions: async (q: TransactionQuery): Promise<TransactionPage> =>
    transactionPageSchema.parse(
      await request(`/transactions${queryString(q as Record<string, string | number>)}`),
    ),
  transaction: async (id: number): Promise<Transaction> =>
    transactionSchema.parse(await request(`/transactions/${id}`)),
  updateTransaction: async (id: number, edit: UpdateTransaction): Promise<Transaction> =>
    transactionSchema.parse(await send('PATCH', `/transactions/${id}`, edit)),
  bulkUpdateTransactions: async (body: BulkUpdateTransactions) =>
    z.object({ updated: z.number() }).parse(await send('POST', '/transactions/bulk', body)),

  // Categories
  categories: async (): Promise<Category[]> =>
    categorySchema.array().parse(await request('/categories')),
  createCategory: async (body: CreateCategory): Promise<Category> =>
    categorySchema.parse(await send('POST', '/categories', body)),
  updateCategory: async (id: number, body: UpdateCategory): Promise<Category> =>
    categorySchema.parse(await send('PATCH', `/categories/${id}`, body)),
  deleteCategory: async (id: number) => {
    await send('DELETE', `/categories/${id}`);
  },
  mergeCategory: async (id: number, targetId: number): Promise<Category> =>
    categorySchema.parse(await send('POST', `/categories/${id}/merge`, { targetId })),

  budgetSuggestions: async (months: number): Promise<BudgetSuggestions> =>
    budgetSuggestionsSchema.parse(await request(`/budgets/suggestions${queryString({ months })}`)),
  setTotalBudget: async (amountCents: number | null) => {
    await send('PUT', '/budgets/total', { amountCents });
  },

  // Recurring bills & income
  recurring: async (): Promise<Recurring[]> =>
    recurringSchema.array().parse(await request('/recurring')),
  createRecurring: async (body: RecurringInput): Promise<Recurring> =>
    recurringSchema.parse(await send('POST', '/recurring', body)),
  updateRecurring: async (id: number, body: RecurringUpdate): Promise<Recurring> =>
    recurringSchema.parse(await send('PATCH', `/recurring/${id}`, body)),
  deleteRecurring: async (id: number) => {
    await send('DELETE', `/recurring/${id}`);
  },
  recurringSuggestions: async (): Promise<RecurringSuggestion[]> =>
    recurringSuggestionSchema.array().parse(await request('/recurring/suggestions')),
  dismissSuggestion: async (matchKey: string) => {
    await send('POST', '/recurring/suggestions/dismiss', { matchKey });
  },
  upcoming: async (days = 30): Promise<UpcomingItem[]> =>
    upcomingItemSchema.array().parse(await request(`/recurring/upcoming${queryString({ days })}`)),

  // Insights
  forecast: async (months: number): Promise<Forecast> =>
    forecastSchema.parse(await request(`/forecast${queryString({ months })}`)),
  setForecastThreshold: async (amountCents: number | null) => {
    await send('PUT', '/forecast/threshold', { amountCents });
  },
  netWorth: async (months: number): Promise<NetWorth> =>
    netWorthSchema.parse(await request(`/networth${queryString({ months })}`)),
  reports: async (month: string, months = 6): Promise<Reports> =>
    reportsSchema.parse(await request(`/reports${queryString({ month, months })}`)),

  // Push notifications
  pushConfig: async (): Promise<PushConfig> => pushConfigSchema.parse(await request('/push')),
  pushSubscribe: async (sub: PushSubscribe) => {
    await send('POST', '/push/subscribe', sub);
  },
  pushUnsubscribe: async (endpoint: string) => {
    await send('POST', '/push/unsubscribe', { endpoint });
  },
  setPushPrefs: async (prefs: PushPrefs) => {
    await send('PUT', '/push/prefs', prefs);
  },
  pushTest: async () => pushResultSchema.parse(await send('POST', '/push/test')),
  /** After signing in: this device is now ours; is it subscribed to our alerts? */
  pushClaim: async (endpoint: string) =>
    (await send('POST', '/push/claim', { endpoint })) as { devices: number; mine: boolean },

  // Transfers
  detectTransfers: async (dryRun: boolean): Promise<TransferDetectResult> =>
    transferDetectResultSchema.parse(await send('POST', '/transfers/detect', { dryRun })),

  // Tags
  tags: async (): Promise<Tag[]> => tagSchema.array().parse(await request('/tags')),
  createTag: async (body: CreateTag): Promise<Tag> =>
    tagSchema.parse(await send('POST', '/tags', body)),
  updateTag: async (id: number, body: UpdateTag): Promise<Tag> =>
    tagSchema.parse(await send('PATCH', `/tags/${id}`, body)),
  deleteTag: async (id: number) => {
    await send('DELETE', `/tags/${id}`);
  },

  // Rules
  rules: async (): Promise<Rule[]> => ruleSchema.array().parse(await request('/rules')),
  createRule: async (body: RuleInput): Promise<Rule> =>
    ruleSchema.parse(await send('POST', '/rules', body)),
  updateRule: async (id: number, body: RuleUpdate): Promise<Rule> =>
    ruleSchema.parse(await send('PATCH', `/rules/${id}`, body)),
  deleteRule: async (id: number) => {
    await send('DELETE', `/rules/${id}`);
  },
  reorderRules: async (ids: number[]): Promise<Rule[]> =>
    ruleSchema.array().parse(await send('POST', '/rules/reorder', { ids })),
  previewRule: async (body: RuleInput): Promise<RulePreview> =>
    rulePreviewSchema.parse(await send('POST', '/rules/preview', body)),
  applyRules: async (dryRun: boolean): Promise<ApplyRulesResult> =>
    applyRulesResultSchema.parse(await send('POST', '/rules/apply', { dryRun })),
};
