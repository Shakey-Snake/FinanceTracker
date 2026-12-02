import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import type { BudgetMonth, BudgetStatus } from '@finance/shared';
import type { Db } from '../db/client';
import { budgets, categories, transactions } from '../db/schema';
import { nzDate } from '../lib/dates';

// All budget maths happens on NZ calendar months ("YYYY-MM") using transactions.posted_on.
// Transfers (is_transfer, or a transfer-type category) never count as spending.

export function currentMonth(now = new Date()): string {
  return nzDate(now).slice(0, 7);
}

export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Fraction of the month elapsed in NZ: 1 for past months, 0 for future ones. */
export function monthElapsed(month: string, now = new Date()): number {
  const today = nzDate(now);
  const cur = today.slice(0, 7);
  if (month < cur) return 1;
  if (month > cur) return 0;
  return Number(today.slice(8, 10)) / daysInMonth(month);
}

/** Net amount (cents, signed) per month per category, non-transfer, from `fromMonth`. */
function netByMonthAndCategory(
  db: Db,
  fromMonth: string,
  toMonth: string,
): Map<string, Map<number | null, number>> {
  const rows = db
    .select({
      month: sql<string>`substr(${transactions.postedOn}, 1, 7)`,
      categoryId: transactions.categoryId,
      // Within a real category, refunds offset spending. Uncategorised money in (salary,
      // refunds we can't place) must not cancel out uncategorised spending, so that
      // bucket only counts money out.
      net: sql<number>`case when ${transactions.categoryId} is null
        then sum(case when ${transactions.amountCents} < 0 then ${transactions.amountCents} else 0 end)
        else sum(${transactions.amountCents}) end`,
    })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        eq(transactions.isTransfer, false),
        sql`coalesce(${categories.type}, 'expense') <> 'transfer'`,
        gte(transactions.postedOn, `${fromMonth}-01`),
        lte(transactions.postedOn, `${toMonth}-31`),
      ),
    )
    .groupBy(sql`substr(${transactions.postedOn}, 1, 7)`, transactions.categoryId)
    .all();

  const out = new Map<string, Map<number | null, number>>();
  for (const r of rows) {
    const m = out.get(r.month) ?? new Map<number | null, number>();
    m.set(r.categoryId, Number(r.net));
    out.set(r.month, m);
  }
  return out;
}

export function computeBudgetMonth(db: Db, month: string, now = new Date()): BudgetMonth {
  const all = db.select().from(budgets).orderBy(asc(budgets.id)).all();
  const active = all.filter((b) => b.startMonth <= month);

  const cats = db
    .select({ id: categories.id, parentId: categories.parentId, type: categories.type })
    .from(categories)
    .all();
  const childrenOf = (id: number) => cats.filter((c) => c.parentId === id).map((c) => c.id);
  const coverage = new Map(active.map((b) => [b.id, [b.categoryId, ...childrenOf(b.categoryId)]]));

  const earliest = active.reduce(
    (min, b) => (b.rollover && b.startMonth < min ? b.startMonth : min),
    month,
  );
  const net = netByMonthAndCategory(db, earliest, month);

  const spentIn = (m: string, catIds: number[]) => {
    const byCat = net.get(m);
    if (!byCat) return 0;
    const sum = catIds.reduce((s, id) => s + (byCat.get(id) ?? 0), 0);
    return Math.max(0, -sum);
  };

  const statuses: BudgetStatus[] = active.map((b) => {
    const catIds = coverage.get(b.id)!;
    let carried = 0;
    if (b.rollover) {
      for (let m = b.startMonth; m < month; m = addMonths(m, 1)) {
        carried += b.amountCents - spentIn(m, catIds);
      }
    }
    const available = b.amountCents + carried;
    const spent = spentIn(month, catIds);
    return {
      id: b.id,
      categoryId: b.categoryId,
      period: b.period,
      amountCents: b.amountCents,
      rollover: b.rollover,
      startMonth: b.startMonth,
      carriedCents: carried,
      availableCents: available,
      spentCents: spent,
      remainingCents: available - spent,
      // Nothing available (overspent earlier via rollover): any spending counts as over.
      progress: available > 0 ? spent / available : spent > 0 ? 2 : 0,
    };
  });

  // Unbudgeted: expense spending in categories no active budget covers (incl. uncategorised).
  const covered = new Set([...coverage.values()].flat());
  const typeOf = new Map(cats.map((c) => [c.id, c.type]));
  let unbudgeted = 0;
  for (const [catId, amount] of net.get(month) ?? []) {
    if (catId !== null && (covered.has(catId) || typeOf.get(catId) !== 'expense')) continue;
    unbudgeted += Math.max(0, -amount);
  }

  // A parent budget already includes its children: don't double-count child budgets in totals.
  const parentBudgeted = new Set(active.map((b) => b.categoryId));
  const countsInTotal = (s: BudgetStatus) => {
    const parent = cats.find((c) => c.id === s.categoryId)?.parentId;
    return parent === null || parent === undefined || !parentBudgeted.has(parent);
  };

  return {
    month,
    elapsed: monthElapsed(month, now),
    budgets: statuses,
    totalAvailableCents: statuses.filter(countsInTotal).reduce((n, s) => n + s.availableCents, 0),
    totalSpentCents: statuses.filter(countsInTotal).reduce((n, s) => n + s.spentCents, 0),
    unbudgetedSpentCents: unbudgeted,
  };
}
