import { z } from 'zod';
import { transactionSchema } from './transactions';

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

export const budgetInputSchema = z.object({
  categoryId: z.number().int(),
  amountCents: z.number().int().positive().max(100_000_000),
  rollover: z.boolean().optional(),
  /** Defaults to the current month. */
  startMonth: monthSchema.optional(),
});
export type BudgetInput = z.input<typeof budgetInputSchema>;

export const budgetUpdateSchema = budgetInputSchema.omit({ categoryId: true }).partial();
export type BudgetUpdate = z.input<typeof budgetUpdateSchema>;

export const budgetStatusSchema = z.object({
  id: z.number().int(),
  categoryId: z.number().int(),
  period: z.literal('monthly'),
  amountCents: z.number().int(),
  rollover: z.boolean(),
  startMonth: z.string(),
  /** Carried in from earlier months (rollover only; can be negative). */
  carriedCents: z.number().int(),
  /** amount + carried. */
  availableCents: z.number().int(),
  /** Net spending this period (refunds reduce it; never below 0). */
  spentCents: z.number().int(),
  remainingCents: z.number().int(),
  /** spent / available, 0..n (1 = fully used). */
  progress: z.number(),
});
export type BudgetStatus = z.infer<typeof budgetStatusSchema>;

export const budgetMonthSchema = z.object({
  month: z.string(),
  /** Fraction of the month elapsed (NZ time); 1 for past months, 0 for future. */
  elapsed: z.number(),
  budgets: z.array(budgetStatusSchema),
  totalAvailableCents: z.number().int(),
  totalSpentCents: z.number().int(),
  /** Spending in categories (or uncategorised) not covered by any budget. */
  unbudgetedSpentCents: z.number().int(),
});
export type BudgetMonth = z.infer<typeof budgetMonthSchema>;

export const dashboardSchema = z.object({
  month: z.string(),
  incomeCents: z.number().int(),
  /** Positive number: money out, excluding transfers. */
  spendingCents: z.number().int(),
  budgets: budgetMonthSchema,
  recent: z.array(transactionSchema),
  uncategorisedCount: z.number().int(),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
