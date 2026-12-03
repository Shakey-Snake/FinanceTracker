import { and, asc, eq, min } from 'drizzle-orm';
import type { NetWorth, NetWorthPoint } from '@finance/shared';
import type { Db } from '../db/client';
import { accounts, balanceSnapshots, transactions } from '../db/schema';
import { nzDate } from '../lib/dates';
import { addDays, addMonthsClamped } from '../recurring/schedule';

/** Balances that move with markets, not just transactions: use recorded snapshots instead. */
const MARKET_TYPES = new Set(['KIWISAVER', 'INVESTMENT']);

/**
 * Net worth over time, one point per week ending today.
 *
 * Bank, card and loan accounts are reconstructed backwards from today's balance by undoing
 * later settled transactions, so history goes back as far as your synced transactions
 * (up to ~2 years) even though the app is new. KiwiSaver/investment balances change with the
 * market, so they use the daily balance snapshots taken at each sync; before the first
 * snapshot they're shown flat at that first value.
 */
export function buildNetWorth(db: Db, months: number, now = new Date()): NetWorth {
  const today = nzDate(now);
  const accts = db
    .select()
    .from(accounts)
    .where(eq(accounts.isHidden, false))
    .all()
    .filter((a) => a.balanceCents !== null);

  // Don't draw a flat line before your history begins: start one week before the earliest
  // synced transaction (a flat stretch would wrongly suggest nothing changed).
  const earliest = db
    .select({ first: min(transactions.postedOn) })
    .from(transactions)
    .where(eq(transactions.isPending, false))
    .get()?.first;
  const requested = addMonthsClamped(today, -months);
  const start = earliest && addDays(earliest, -7) > requested ? addDays(earliest, -7) : requested;
  const dates: string[] = [];
  for (let d = today; d >= start; d = addDays(d, -7)) dates.push(d);
  dates.reverse();

  const series = new Map<number, number[]>();
  for (const a of accts) {
    if (MARKET_TYPES.has(a.type)) {
      const snaps = db
        .select({ on: balanceSnapshots.snapshotOn, cents: balanceSnapshots.balanceCents })
        .from(balanceSnapshots)
        .where(eq(balanceSnapshots.accountId, a.id))
        .orderBy(asc(balanceSnapshots.snapshotOn))
        .all();
      series.set(
        a.id,
        dates.map((d) => {
          let v = snaps[0]?.cents ?? a.balanceCents!;
          for (const s of snaps) if (s.on <= d) v = s.cents;
          return d >= today ? a.balanceCents! : v;
        }),
      );
      continue;
    }
    // Newest first: walk back through time undoing transactions after each point.
    const txns = db
      .select({ on: transactions.postedOn, cents: transactions.amountCents })
      .from(transactions)
      .where(and(eq(transactions.accountId, a.id), eq(transactions.isPending, false)))
      .all()
      .sort((x, y) => y.on.localeCompare(x.on));
    const values: number[] = new Array(dates.length);
    let balance = a.balanceCents!;
    let i = 0;
    for (let k = dates.length - 1; k >= 0; k--) {
      while (i < txns.length && txns[i]!.on > dates[k]!) {
        balance -= txns[i]!.cents;
        i++;
      }
      values[k] = balance;
    }
    series.set(a.id, values);
  }

  const points: NetWorthPoint[] = dates.map((date, k) => {
    let assets = 0;
    let liabilities = 0;
    const byAccount: Record<string, number> = {};
    for (const a of accts) {
      const v = series.get(a.id)![k]!;
      byAccount[String(a.id)] = v;
      if (v >= 0) assets += v;
      else liabilities -= v;
    }
    return {
      date,
      totalCents: assets - liabilities,
      assetsCents: assets,
      liabilitiesCents: liabilities,
      byAccount,
    };
  });

  const current = points.at(-1)?.totalCents ?? 0;
  return {
    points,
    accounts: accts.map((a) => ({ id: a.id, name: a.name, balanceCents: a.balanceCents! })),
    currentCents: current,
    changeCents: current - (points[0]?.totalCents ?? current),
  };
}
