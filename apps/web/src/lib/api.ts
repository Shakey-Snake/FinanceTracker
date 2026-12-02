import {
  accountSchema,
  applyRulesResultSchema,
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
  type ApplyRulesResult,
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

function send(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) {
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
