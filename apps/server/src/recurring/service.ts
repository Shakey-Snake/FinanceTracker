import { and, asc, eq, gte } from 'drizzle-orm';
import type { Recurring, UpcomingItem } from '@finance/shared';
import type { Db } from '../db/client';
import { recurringEvents, transactions } from '../db/schema';
import { nzDate } from '../lib/dates';
import { matchKeyFor } from './detect';
import { addDays, monthlyEquivalent, nextOccurrence, occurrencesBetween } from './schedule';

export function todayNz(now = new Date()): string {
  return nzDate(now);
}

/** Last time we saw each match key in your transactions (last ~13 months). */
function lastSeenByKey(db: Db, today: string): Map<string, string> {
  const rows = db
    .select({
      postedOn: transactions.postedOn,
      description: transactions.description,
      merchant: transactions.merchant,
    })
    .from(transactions)
    .where(and(eq(transactions.isPending, false), gte(transactions.postedOn, addDays(today, -400))))
    .all();
  const out = new Map<string, string>();
  for (const r of rows) {
    const k = matchKeyFor(r.description, r.merchant);
    if ((out.get(k) ?? '') < r.postedOn) out.set(k, r.postedOn);
  }
  return out;
}

export function listRecurring(db: Db, now = new Date()): Recurring[] {
  const today = todayNz(now);
  const events = db.select().from(recurringEvents).orderBy(asc(recurringEvents.name)).all();
  const seen = events.some((e) => e.matchKey)
    ? lastSeenByKey(db, today)
    : new Map<string, string>();
  return events.map((e) => ({
    id: e.id,
    name: e.name,
    amountCents: e.amountCents,
    frequency: e.frequency,
    anchorDate: e.anchorDate,
    endDate: e.endDate,
    categoryId: e.categoryId,
    accountId: e.accountId,
    matchKey: e.matchKey,
    isActive: e.isActive,
    source: e.source,
    nextDate: e.isActive ? nextOccurrence(e.anchorDate, e.frequency, today, e.endDate) : null,
    monthlyEquivalentCents: monthlyEquivalent(e.amountCents, e.frequency),
    lastSeen: e.matchKey ? (seen.get(e.matchKey) ?? null) : null,
  }));
}

/** Active recurring occurrences in [from, to], soonest first. */
export function upcoming(db: Db, from: string, to: string): UpcomingItem[] {
  const events = db.select().from(recurringEvents).where(eq(recurringEvents.isActive, true)).all();
  const items: UpcomingItem[] = [];
  for (const e of events) {
    for (const date of occurrencesBetween(e.anchorDate, e.frequency, from, to, e.endDate)) {
      items.push({
        recurringId: e.id,
        name: e.name,
        date,
        amountCents: e.amountCents,
        categoryId: e.categoryId,
      });
    }
  }
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

/**
 * Recurring items still due in `month` after today, as a positive total: bills (money out) or
 * income (money in). Zero for past months; the whole month for future months.
 */
function stillDue(db: Db, month: string, now: Date, kind: 'bills' | 'income'): number {
  const today = todayNz(now);
  const monthEnd = `${month}-31`;
  if (monthEnd <= today) return 0;
  const from = `${month}-01` > today ? `${month}-01` : addDays(today, 1);
  return upcoming(db, from, monthEnd)
    .filter((i) => (kind === 'bills' ? i.amountCents < 0 : i.amountCents > 0))
    .reduce((s, i) => s + Math.abs(i.amountCents), 0);
}

/** Bills (money out) still due in `month` after today. */
export function billsStillDue(db: Db, month: string, now = new Date()): number {
  return stillDue(db, month, now, 'bills');
}

/** Recurring income (money in) still due in `month` after today. */
export function incomeStillDue(db: Db, month: string, now = new Date()): number {
  return stillDue(db, month, now, 'income');
}
