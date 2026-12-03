import { z } from 'zod';

const intParam = z.coerce.number().int();
const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const transactionQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Searches description, merchant and notes. */
  q: z.string().trim().max(100).optional(),
  accountId: intParam.optional(),
  /** A category id (includes its sub-categories), or "none" for uncategorised. */
  categoryId: z.union([z.literal('none'), intParam]).optional(),
  /** NZ calendar dates, inclusive. */
  from: dateParam.optional(),
  to: dateParam.optional(),
  direction: z.enum(['in', 'out']).optional(),
  /** Bounds on the absolute amount, in cents. */
  minAbsCents: intParam.min(0).optional(),
  maxAbsCents: intParam.min(0).optional(),
  pending: z.enum(['only', 'exclude']).optional(),
  /** Only transactions carrying this tag. */
  tagId: intParam.optional(),
});
export type TransactionQuery = z.input<typeof transactionQuerySchema>;

export const categorySourceSchema = z.enum(['manual', 'rule', 'akahu']);

export const transactionSchema = z.object({
  id: z.number().int(),
  date: z.string(),
  postedOn: z.string(),
  description: z.string(),
  merchant: z.string().nullable(),
  amountCents: z.number().int(),
  balanceAfterCents: z.number().int().nullable(),
  type: z.string().nullable(),
  isPending: z.boolean(),
  isTransfer: z.boolean(),
  transferSource: z.enum(['auto', 'manual']).nullable(),
  transferPairId: z.number().int().nullable(),
  notes: z.string().nullable(),
  akahuCategory: z.string().nullable(),
  accountId: z.number().int(),
  accountName: z.string(),
  categoryId: z.number().int().nullable(),
  categorySource: categorySourceSchema.nullable(),
  categoryRuleId: z.number().int().nullable(),
  tagIds: z.array(z.number().int()),
});
export type Transaction = z.infer<typeof transactionSchema>;

export const transactionPageSchema = z.object({
  items: z.array(transactionSchema),
  nextCursor: z.string().nullable(),
  /** Only on the first page (no cursor): totals for the whole filtered set. */
  total: z.number().int().nullable(),
  sumCents: z.number().int().nullable(),
});
export type TransactionPage = z.infer<typeof transactionPageSchema>;

/**
 * categoryId: a number sets it manually (rules won't touch it again);
 * null clears the manual choice and lets rules / Akahu re-categorise it.
 */
const editFields = {
  categoryId: z.number().int().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  isTransfer: z.boolean().optional(),
};

const tagIdList = z.array(z.number().int()).max(50);

export const updateTransactionSchema = z.object({
  ...editFields,
  /** Replaces the transaction's tags with exactly this set. */
  tagIds: tagIdList.optional(),
});
export type UpdateTransaction = z.input<typeof updateTransactionSchema>;

export const bulkUpdateTransactionsSchema = z.object({
  ids: z.array(z.number().int()).min(1).max(5000),
  ...editFields,
  addTagIds: tagIdList.optional(),
  removeTagIds: tagIdList.optional(),
});
export type BulkUpdateTransactions = z.input<typeof bulkUpdateTransactionsSchema>;
