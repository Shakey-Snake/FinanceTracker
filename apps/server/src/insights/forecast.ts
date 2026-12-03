import { count, eq, gte } from 'drizzle-orm';
import type { Forecast, ForecastDay, ForecastEvent } from '@finance/shared';
import { usualDailySpend } from '../budgets/budget-calc';
import type { Db } from '../db/client';
import { accounts, recurringEvents, transactions } from '../db/schema';
import { getSetting } from '../db/settings';
import { nzDate } from '../lib/dates';
import { addDays, addMonthsClamped, occurrencesBetween } from '../recurring/schedule';

export const THRESHOLD_KEY = 'forecast.low_balance_cents';

/** Everyday money accounts. Investments and loans don't fund day-to-day cash flow. */
const CASH_TYPES = new Set(['CHECKING', 'SAVINGS', 'CREDITCARD']);

export function getThreshold(db: Db): number {
  const v = getSetting(db, THRESHOLD_KEY);
  return v ? Number(v) : 0;
}

/**
 * Projects end-of-day balances from tomorrow for `months` months:
 *   start  = each account's current balance (from the last sync)
 *   + each active recurring item on its scheduled dates (bills and income)
 *   − your usual day-to-day spending every day (bills and transfers excluded)
 * Items without an account, and day-to-day spending, come out of the default account: the
 * everyday (cheque) account you use most.
 */
export function buildForecast(db: Db, months: number, now = new Date()): Forecast {
  const today = nzDate(now);
  const from = addDays(today, 1);
  const to = addMonthsClamped(today, months);
  const threshold = getThreshold(db);

  const recurring = db
    .select()
    .from(recurringEvents)
    .where(eq(recurringEvents.isActive, true))
    .all();
  const referenced = new Set(
    recurring.map((r) => r.accountId).filter((x): x is number => x !== null),
  );
  const accts = db
    .select()
    .from(accounts)
    .where(eq(accounts.isHidden, false))
    .all()
    .filter((a) => a.balanceCents !== null && (CASH_TYPES.has(a.type) || referenced.has(a.id)));

  // Default account: the CHECKING account with the most recent activity.
  const activity = new Map(
    db
      .select({ id: transactions.accountId, n: count() })
      .from(transactions)
      .where(gte(transactions.postedOn, addDays(today, -90)))
      .groupBy(transactions.accountId)
      .all()
      .map((r) => [r.id, r.n]),
  );
  const ranked = [...accts].sort(
    (a, b) =>
      Number(b.type === 'CHECKING') - Number(a.type === 'CHECKING') ||
      (activity.get(b.id) ?? 0) - (activity.get(a.id) ?? 0) ||
      a.id - b.id,
  );
  const defaultId = ranked[0]?.id ?? null;
  const ids = new Set(accts.map((a) => a.id));
  const daily = defaultId === null ? 0 : usualDailySpend(db, today);

  // Scheduled events by date.
  const eventsByDate = new Map<string, ForecastEvent[]>();
  if (defaultId !== null) {
    for (const r of recurring) {
      const accountId = r.accountId !== null && ids.has(r.accountId) ? r.accountId : defaultId;
      for (const date of occurrencesBetween(r.anchorDate, r.frequency, from, to, r.endDate)) {
        const list = eventsByDate.get(date) ?? [];
        list.push({ name: r.name, amountCents: r.amountCents, accountId, recurringId: r.id });
        eventsByDate.set(date, list);
      }
    }
  }

  const balances = new Map(accts.map((a) => [a.id, a.balanceCents!]));
  const startTotal = [...balances.values()].reduce((s, v) => s + v, 0);
  const lowestByAccount = new Map(
    accts.map((a) => [a.id, { date: today, balanceCents: a.balanceCents! }]),
  );
  const belowByAccount = new Map<number, string | null>(
    accts.map((a) => [a.id, a.balanceCents! < threshold ? today : null]),
  );
  let lowest = { date: today, balanceCents: startTotal };
  let firstBelow: string | null = startTotal < threshold ? today : null;

  const days: ForecastDay[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const events = (eventsByDate.get(date) ?? []).sort((a, b) => a.amountCents - b.amountCents);
    for (const e of events) balances.set(e.accountId, balances.get(e.accountId)! + e.amountCents);
    if (defaultId !== null && daily > 0) balances.set(defaultId, balances.get(defaultId)! - daily);

    let total = 0;
    const byAccount: Record<string, number> = {};
    for (const [id, bal] of balances) {
      total += bal;
      byAccount[String(id)] = bal;
      if (bal < lowestByAccount.get(id)!.balanceCents)
        lowestByAccount.set(id, { date, balanceCents: bal });
      if (bal < threshold && belowByAccount.get(id) === null) belowByAccount.set(id, date);
    }
    if (total < lowest.balanceCents) lowest = { date, balanceCents: total };
    if (total < threshold && firstBelow === null) firstBelow = date;
    days.push({ date, balanceCents: total, byAccount, events });
  }

  return {
    from,
    to,
    thresholdCents: threshold,
    startBalanceCents: startTotal,
    accounts: accts.map((a) => ({
      id: a.id,
      name: a.name,
      startBalanceCents: a.balanceCents!,
      isDefault: a.id === defaultId,
      lowest: lowestByAccount.get(a.id)!,
      firstBelowThreshold: belowByAccount.get(a.id) ?? null,
    })),
    days,
    lowest,
    firstBelowThreshold: firstBelow,
    endBalanceCents: days.at(-1)?.balanceCents ?? startTotal,
    assumptions: {
      dailyVariableSpendCents: daily,
      recurringItems: recurring.length,
      defaultAccountName: accts.find((a) => a.id === defaultId)?.name ?? null,
    },
  };
}
