import { z } from 'zod';

// Lenient schemas: validate the fields we rely on, keep everything else (passthrough)
// so the raw payload can be stored for later phases.

export const akahuAccountSchema = z
  .object({
    _id: z.string(),
    name: z.string(),
    status: z.string(),
    type: z.string(),
    formatted_account: z.string().nullish(),
    connection: z.object({ _id: z.string().optional(), name: z.string() }).passthrough(),
    balance: z
      .object({
        currency: z.string().default('NZD'),
        current: z.number().nullish(),
        available: z.number().nullish(),
      })
      .passthrough()
      .nullish(),
    refreshed: z
      .object({ balance: z.string().nullish(), transactions: z.string().nullish() })
      .passthrough()
      .nullish(),
  })
  .passthrough();
export type AkahuAccount = z.infer<typeof akahuAccountSchema>;

export const akahuTransactionSchema = z
  .object({
    _id: z.string(),
    _account: z.string(),
    date: z.string(),
    description: z.string(),
    amount: z.number(),
    balance: z.number().nullish(),
    type: z.string().nullish(),
    updated_at: z.string().nullish(),
    merchant: z.object({ name: z.string() }).passthrough().nullish(),
    category: z
      .object({
        name: z.string(),
        groups: z
          .object({ personal_finance: z.object({ name: z.string() }).passthrough().nullish() })
          .passthrough()
          .nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();
export type AkahuTransaction = z.infer<typeof akahuTransactionSchema>;

/** Pending transactions have no `_id` and little enrichment (per Akahu docs). */
export const akahuPendingTransactionSchema = z
  .object({
    _account: z.string(),
    date: z.string(),
    description: z.string(),
    amount: z.number(),
    type: z.string().nullish(),
    updated_at: z.string().nullish(),
  })
  .passthrough();
export type AkahuPendingTransaction = z.infer<typeof akahuPendingTransactionSchema>;

export const listResponse = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ success: z.literal(true), items: z.array(item) });

export const pagedResponse = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    success: z.literal(true),
    items: z.array(item),
    cursor: z.object({ next: z.string().nullable() }).nullish(),
  });
