import type { RecurringFrequency } from '@finance/shared';

// Date maths on NZ calendar dates ("YYYY-MM-DD"), done in UTC so DST never shifts a day.

export function parseDay(d: string): Date {
  return new Date(`${d}T00:00:00Z`);
}

export function formatDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(d: string, n: number): string {
  return formatDay(new Date(parseDay(d).getTime() + n * 86_400_000));
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
}

/** Same day-of-month `months` later, clamped to the month's length (31 Jan + 1 → 28/29 Feb). */
export function addMonthsClamped(anchor: string, months: number): string {
  const a = parseDay(anchor);
  const y = a.getUTCFullYear();
  const m = a.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return formatDay(new Date(Date.UTC(y, m, Math.min(a.getUTCDate(), lastDay))));
}

const DAY_STEP: Partial<Record<RecurringFrequency, number>> = { weekly: 7, fortnightly: 14 };
const MONTH_STEP: Partial<Record<RecurringFrequency, number>> = {
  monthly: 1,
  quarterly: 3,
  yearly: 12,
};

/** Typical days between occurrences, for detection and display. */
export const PERIOD_DAYS: Record<RecurringFrequency, number> = {
  weekly: 7,
  fortnightly: 14,
  monthly: 30.44,
  quarterly: 91.31,
  yearly: 365.25,
};

/** The k-th occurrence counting from the anchor (k may be negative). */
export function occurrence(anchor: string, frequency: RecurringFrequency, k: number): string {
  const days = DAY_STEP[frequency];
  if (days) return addDays(anchor, k * days);
  // Always step from the anchor (not the previous date) so clamping never drifts.
  return addMonthsClamped(anchor, k * MONTH_STEP[frequency]!);
}

/** All occurrences in [from, to] (inclusive), never before the anchor or after endDate. */
export function occurrencesBetween(
  anchor: string,
  frequency: RecurringFrequency,
  from: string,
  to: string,
  endDate: string | null = null,
): string[] {
  const out: string[] = [];
  const start = from > anchor ? from : anchor;
  // Jump close to `start` instead of walking from the anchor one step at a time.
  let k = Math.max(0, Math.floor(daysBetween(anchor, start) / PERIOD_DAYS[frequency]) - 1);
  for (;;) {
    const d = occurrence(anchor, frequency, k);
    if (d > to || (endDate && d > endDate)) break;
    if (d >= start) out.push(d);
    k++;
  }
  return out;
}

export function nextOccurrence(
  anchor: string,
  frequency: RecurringFrequency,
  onOrAfter: string,
  endDate: string | null = null,
): string | null {
  // A year (or a bit more) always contains at least one occurrence of every frequency.
  return (
    occurrencesBetween(anchor, frequency, onOrAfter, addDays(onOrAfter, 400), endDate)[0] ?? null
  );
}

/** Average monthly amount: weekly × 52/12, fortnightly × 26/12, quarterly ÷ 3, yearly ÷ 12. */
export function monthlyEquivalent(amountCents: number, frequency: RecurringFrequency): number {
  const perYear = { weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4, yearly: 1 }[frequency];
  return Math.round((amountCents * perYear) / 12);
}
