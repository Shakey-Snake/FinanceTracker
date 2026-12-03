import { z } from 'zod';

export const recurringFrequencySchema = z.enum([
  'weekly',
  'fortnightly',
  'monthly',
  'quarterly',
  'yearly',
]);
export type RecurringFrequency = z.infer<typeof recurringFrequencySchema>;

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const recurringInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** Signed cents: bills negative, income positive. */
  amountCents: z
    .number()
    .int()
    .refine((n) => n !== 0, 'Amount cannot be zero'),
  frequency: recurringFrequencySchema,
  /** Any date it happens(ed) on; the schedule steps from here. */
  anchorDate: isoDay,
  endDate: isoDay.nullable().optional(),
  categoryId: z.number().int().nullable().optional(),
  accountId: z.number().int().nullable().optional(),
  matchKey: z.string().max(120).nullable().optional(),
  isActive: z.boolean().optional(),
  source: z.enum(['manual', 'detected']).optional(),
});
export type RecurringInput = z.input<typeof recurringInputSchema>;

export const recurringUpdateSchema = recurringInputSchema.partial();
export type RecurringUpdate = z.input<typeof recurringUpdateSchema>;

export const recurringSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  amountCents: z.number().int(),
  frequency: recurringFrequencySchema,
  anchorDate: z.string(),
  endDate: z.string().nullable(),
  categoryId: z.number().int().nullable(),
  accountId: z.number().int().nullable(),
  matchKey: z.string().nullable(),
  isActive: z.boolean(),
  source: z.enum(['manual', 'detected']),
  /** Next occurrence on or after today (null if ended/inactive). */
  nextDate: z.string().nullable(),
  /** Average per month, for comparing frequencies (e.g. weekly × 52 / 12). */
  monthlyEquivalentCents: z.number().int(),
  /** Most recent matching transaction date, if linked by matchKey. */
  lastSeen: z.string().nullable(),
});
export type Recurring = z.infer<typeof recurringSchema>;

export const recurringSuggestionSchema = z.object({
  matchKey: z.string(),
  name: z.string(),
  amountCents: z.number().int(),
  frequency: recurringFrequencySchema,
  /** Most recent occurrence: the anchor for the schedule. */
  lastDate: z.string(),
  nextDate: z.string(),
  occurrences: z.number().int(),
  /** 0..1: how regular the timing and amounts are. */
  confidence: z.number(),
  categoryId: z.number().int().nullable(),
  accountId: z.number().int().nullable(),
});
export type RecurringSuggestion = z.infer<typeof recurringSuggestionSchema>;

export const upcomingItemSchema = z.object({
  recurringId: z.number().int(),
  name: z.string(),
  date: z.string(),
  amountCents: z.number().int(),
  categoryId: z.number().int().nullable(),
});
export type UpcomingItem = z.infer<typeof upcomingItemSchema>;

export const transferDetectResultSchema = z.object({
  dryRun: z.boolean(),
  pairs: z.array(
    z.object({
      outId: z.number().int(),
      inId: z.number().int(),
      amountCents: z.number().int(),
      outDate: z.string(),
      inDate: z.string(),
      outAccount: z.string(),
      inAccount: z.string(),
      description: z.string(),
    }),
  ),
});
export type TransferDetectResult = z.infer<typeof transferDetectResultSchema>;
