import { z } from 'zod';

export const syncTriggerSchema = z.enum(['manual', 'schedule', 'cli']);
export type SyncTrigger = z.infer<typeof syncTriggerSchema>;

/** Error codes recorded on failed syncs. AKAHU_AUTH means the user must reconnect in Akahu. */
export const syncErrorCodeSchema = z.enum([
  'AKAHU_AUTH',
  'AKAHU_RATE_LIMIT',
  'AKAHU_ERROR',
  'NETWORK',
  'NOT_CONFIGURED',
  'INTERNAL',
]);
export type SyncErrorCode = z.infer<typeof syncErrorCodeSchema>;

export const syncLogEntrySchema = z.object({
  id: z.number().int(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  status: z.enum(['running', 'success', 'error']),
  trigger: syncTriggerSchema,
  kind: z.enum(['backfill', 'incremental']).nullable(),
  accounts: z.number().int(),
  added: z.number().int(),
  updated: z.number().int(),
  removed: z.number().int(),
  pending: z.number().int(),
  refreshRequested: z.boolean(),
  errorCode: syncErrorCodeSchema.nullable(),
  error: z.string().nullable(),
});
export type SyncLogEntry = z.infer<typeof syncLogEntrySchema>;

export const syncRequestSchema = z.object({
  /** Ask Akahu to re-pull from the bank first (subject to a 15-minute cooldown). */
  refresh: z.boolean().optional().default(false),
});
export type SyncRequest = z.input<typeof syncRequestSchema>;

export const syncStatusSchema = z.object({
  configured: z.boolean(),
  running: z.boolean(),
  /** True when the most recent finished sync failed with an Akahu auth error. */
  needsReconnect: z.boolean(),
  schedule: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  recent: z.array(syncLogEntrySchema),
});
export type SyncStatus = z.infer<typeof syncStatusSchema>;

export const accountSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  institution: z.string(),
  type: z.string(),
  formattedAccount: z.string().nullable(),
  status: z.string(),
  currency: z.string(),
  balanceCents: z.number().int().nullable(),
  availableCents: z.number().int().nullable(),
  lastSyncedAt: z.string().nullable(),
  akahuRefreshedAt: z.string().nullable(),
  isHidden: z.boolean(),
  transactionCount: z.number().int(),
});
export type Account = z.infer<typeof accountSchema>;
