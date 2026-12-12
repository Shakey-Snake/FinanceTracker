import { z } from 'zod';
import { transactionSchema } from './transactions';

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

export const budgetInputSchema = z.object({
  categoryId: z.number().int(),
  amountCents: z.number().int().positive().max(100_000_000),
  rollover: z.boolean().optional(),
  /** Defaults to the current month. */
  startMonth: monthSchema.optional(),
  /** The plan it belongs to. Defaults to the plan the start month uses. */
  planId: z.number().int().optional(),
});
export type BudgetInput = z.input<typeof budgetInputSchema>;

export const budgetUpdateSchema = budgetInputSchema
  .omit({ categoryId: true, startMonth: true, planId: true })
  .partial()
  .extend({
    /** Month a new amount takes effect (defaults to the current month); earlier months keep theirs. */
    fromMonth: monthSchema.optional(),
  });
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

export const budgetPlanNameSchema = z
  .string()
  .trim()
  .min(1, 'Give the plan a name')
  .max(40, 'Keep it under 40 characters');

/** A named set of budgets. The default plan applies to every month that doesn't pick another. */
export const budgetPlanSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  isDefault: z.boolean(),
  budgetCount: z.number().int(),
});
export type BudgetPlan = z.infer<typeof budgetPlanSchema>;

export const budgetPlanInputSchema = z.object({
  name: budgetPlanNameSchema,
  /** Start with a copy of this plan's budgets (and their amount history); omit for none. */
  copyFromPlanId: z.number().int().optional(),
});
export type BudgetPlanInput = z.input<typeof budgetPlanInputSchema>;

export const budgetPlanUpdateSchema = z.object({
  name: budgetPlanNameSchema.optional(),
  /** Make this the default plan (there's always exactly one). */
  isDefault: z.literal(true).optional(),
});
export type BudgetPlanUpdate = z.input<typeof budgetPlanUpdateSchema>;

/** Choose the plan for a month; null (or the default plan) goes back to the default. */
export const budgetPlanMonthSchema = z.object({
  month: monthSchema,
  planId: z.number().int().nullable(),
});
export type BudgetPlanMonth = z.input<typeof budgetPlanMonthSchema>;

export const INCOME_ESTIMATE_BASES = ['actual', 'recurring', 'average'] as const;

export const budgetMonthSchema = z.object({
  month: z.string(),
  /** The plan whose budgets apply to this month. */
  plan: budgetPlanSchema.pick({ id: true, name: true, isDefault: true }),
  /** True when this month picked its plan (rather than using the default). */
  planChosen: z.boolean(),
  /** Every plan, for choosing between them. */
  plans: z.array(budgetPlanSchema),
  /** Income received this month (income or uncategorised money in; refunds excluded). */
  incomeReceivedCents: z.number().int(),
  /** Income still expected later this month (0 for past months). */
  incomeStillDueCents: z.number().int(),
  /** received + still due. */
  estimatedIncomeCents: z.number().int(),
  /**
   * How the estimate was made: "actual" (a past month), "recurring" (your recurring income
   * still due) or "average" (no recurring income set up: your average over the last 3 months).
   */
  incomeEstimateBasis: z.enum(INCOME_ESTIMATE_BASES),
  /** Fraction of the month elapsed (NZ time); 1 for past months, 0 for future. */
  elapsed: z.number(),
  budgets: z.array(budgetStatusSchema),
  totalAvailableCents: z.number().int(),
  totalSpentCents: z.number().int(),
  /** Spending in categories (or uncategorised) not covered by any budget. */
  unbudgetedSpentCents: z.number().int(),
  /** Optional overall monthly spending limit (null = not set). */
  totalBudgetCents: z.number().int().nullable(),
  /** Sum of this month's category budget amounts (parents counted once). */
  allocatedCents: z.number().int(),
  /** All spending this month: budgeted + unbudgeted (transfers excluded). */
  totalMonthSpentCents: z.number().int(),
  /** Net spending per expense category this month (key "none" = uncategorised). */
  spendByCategory: z.record(z.string(), z.number().int()),
  /** Recurring bills (money out) still due later this month. */
  upcomingBillsCents: z.number().int(),
  /**
   * Expected total spending by month end: spent so far + bills still due + your usual
   * day-to-day (non-bill) spending rate × days left. Equals actual spending for past months.
   */
  projectedMonthSpendCents: z.number().int(),
  /** The usual day-to-day spending per day used for the projection. */
  dailyVariableSpendCents: z.number().int(),
});
export type BudgetMonth = z.infer<typeof budgetMonthSchema>;

export const totalBudgetSchema = z.object({
  amountCents: z.number().int().positive().max(1_000_000_000).nullable(),
});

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

export const budgetSuggestionsQuerySchema = z.object({
  months: z.coerce
    .number()
    .int()
    .refine((n) => [3, 6, 12].includes(n), 'Use 3, 6 or 12')
    .default(3),
});

export const budgetSuggestionsSchema = z.object({
  /** The complete months the averages cover, oldest first. */
  months: z.array(z.string()),
  suggestions: z.array(
    z.object({
      categoryId: z.number().int(),
      /** Net spending in each of `months`. */
      monthlyCents: z.array(z.number().int()),
      averageCents: z.number().int(),
      /** The average rounded up to the next $10. */
      suggestedCents: z.number().int(),
      /** This month's budget for the category, if it has one. */
      currentBudgetCents: z.number().int().nullable(),
    }),
  ),
});
export type BudgetSuggestions = z.infer<typeof budgetSuggestionsSchema>;
