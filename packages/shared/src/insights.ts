import { z } from 'zod';

// ---------------------------------------------------------------- forecast

export const forecastQuerySchema = z.object({
  months: z.coerce
    .number()
    .int()
    .refine((n) => [1, 3, 6, 12].includes(n), 'Use 1, 3, 6 or 12')
    .default(3),
});

export const forecastEventSchema = z.object({
  name: z.string(),
  amountCents: z.number().int(),
  accountId: z.number().int(),
  recurringId: z.number().int(),
});
export type ForecastEvent = z.infer<typeof forecastEventSchema>;

export const forecastDaySchema = z.object({
  date: z.string(),
  /** Combined projected balance across forecast accounts at end of day. */
  balanceCents: z.number().int(),
  byAccount: z.record(z.string(), z.number().int()),
  events: z.array(forecastEventSchema),
});
export type ForecastDay = z.infer<typeof forecastDaySchema>;

export const forecastAccountSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  startBalanceCents: z.number().int(),
  /** Where unassigned bills and day-to-day spending are drawn from. */
  isDefault: z.boolean(),
  lowest: z.object({ date: z.string(), balanceCents: z.number().int() }),
  /** First day the account drops below the threshold, if it does. */
  firstBelowThreshold: z.string().nullable(),
});

export const forecastSchema = z.object({
  from: z.string(),
  to: z.string(),
  thresholdCents: z.number().int(),
  startBalanceCents: z.number().int(),
  accounts: z.array(forecastAccountSchema),
  days: z.array(forecastDaySchema),
  lowest: z.object({ date: z.string(), balanceCents: z.number().int() }),
  firstBelowThreshold: z.string().nullable(),
  endBalanceCents: z.number().int(),
  assumptions: z.object({
    /** Usual day-to-day spending per day (last 90 days, bills and transfers excluded). */
    dailyVariableSpendCents: z.number().int(),
    recurringItems: z.number().int(),
    defaultAccountName: z.string().nullable(),
  }),
});
export type Forecast = z.infer<typeof forecastSchema>;

export const thresholdSchema = z.object({ amountCents: z.number().int().nullable() });

// ---------------------------------------------------------------- net worth

export const netWorthQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(24).default(12),
});

export const netWorthPointSchema = z.object({
  date: z.string(),
  totalCents: z.number().int(),
  assetsCents: z.number().int(),
  liabilitiesCents: z.number().int(),
  byAccount: z.record(z.string(), z.number().int()),
});
export type NetWorthPoint = z.infer<typeof netWorthPointSchema>;

export const netWorthSchema = z.object({
  points: z.array(netWorthPointSchema),
  accounts: z.array(
    z.object({ id: z.number().int(), name: z.string(), balanceCents: z.number().int() }),
  ),
  currentCents: z.number().int(),
  /** Change over the whole period. */
  changeCents: z.number().int(),
});
export type NetWorth = z.infer<typeof netWorthSchema>;

// ---------------------------------------------------------------- reports

export const reportsQuerySchema = z.object({
  /** Focus month for the category breakdown, merchants and comparison (default: this month). */
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  /** Months of income-vs-spending trend ending at the focus month. */
  months: z.coerce.number().int().min(2).max(24).default(6),
});

export const reportsSchema = z.object({
  month: z.string(),
  trend: z.array(
    z.object({
      month: z.string(),
      incomeCents: z.number().int(),
      spendingCents: z.number().int(),
      netCents: z.number().int(),
    }),
  ),
  /** Spending in the focus month by top-level category (sub-categories rolled up). */
  byCategory: z.array(
    z.object({
      categoryId: z.number().int().nullable(),
      spentCents: z.number().int(),
      share: z.number(),
    }),
  ),
  /** Focus month vs the month before, by top-level category. */
  compare: z.array(
    z.object({
      categoryId: z.number().int().nullable(),
      thisMonthCents: z.number().int(),
      lastMonthCents: z.number().int(),
      changeCents: z.number().int(),
    }),
  ),
  merchants: z.array(
    z.object({ name: z.string(), spentCents: z.number().int(), count: z.number().int() }),
  ),
  totals: z.object({
    spentCents: z.number().int(),
    lastMonthSpentCents: z.number().int(),
    /** For the current month: last month is only counted up to this day, to compare like with like. */
    compareThroughDay: z.number().int().nullable(),
    incomeCents: z.number().int(),
  }),
});
export type Reports = z.infer<typeof reportsSchema>;
