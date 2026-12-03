import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import type { BudgetMonth, BudgetStatus } from '@finance/shared';
import type { Db } from '../db/client';
import { budgetAmounts, budgets, categories, recurringEvents, transactions } from '../db/schema';
import { getSetting } from '../db/settings';
import { matchKeyFor } from '../recurring/detect';
import { billsStillDue } from '../recurring/service';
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
export function netByMonthAndCategory(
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

export const TOTAL_BUDGET_KEY = 'budget.total_monthly_cents';

export function getTotalBudget(db: Db): number | null {
  const v = getSetting(db, TOTAL_BUDGET_KEY);
  return v ? Number(v) : null;
}

/** Each budget's amount history, newest first. */
function amountHistory(db: Db): Map<number, Array<{ fromMonth: string; amountCents: number }>> {
  const out = new Map<number, Array<{ fromMonth: string; amountCents: number }>>();
  for (const r of db.select().from(budgetAmounts).all()) {
    const list = out.get(r.budgetId) ?? [];
    list.push({ fromMonth: r.fromMonth, amountCents: r.amountCents });
    out.set(r.budgetId, list);
  }
  for (const list of out.values()) list.sort((a, b) => b.fromMonth.localeCompare(a.fromMonth));
  return out;
}

export function computeBudgetMonth(db: Db, month: string, now = new Date()): BudgetMonth {
  const all = db.select().from(budgets).orderBy(asc(budgets.id)).all();
  const active = all.filter((b) => b.startMonth <= month);
  const history = amountHistory(db);
  /** The amount in force for a budget in month m (falls back to the current amount). */
  const amountIn = (b: (typeof all)[number], m: string) =>
    history.get(b.id)?.find((h) => h.fromMonth <= m)?.amountCents ?? b.amountCents;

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
        carried += amountIn(b, m) - spentIn(m, catIds);
      }
    }
    const amount = amountIn(b, month);
    const available = amount + carried;
    const spent = spentIn(month, catIds);
    return {
      id: b.id,
      categoryId: b.categoryId,
      period: b.period,
      amountCents: amount,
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

  // Spending per expense category (positive = money out), for "what if" previews.
  const spendByCategory: Record<string, number> = {};
  for (const [catId, amount] of net.get(month) ?? []) {
    if (catId === null) spendByCategory.none = -amount;
    else if (typeOf.get(catId) === 'expense') spendByCategory[String(catId)] = -amount;
  }

  const counted = statuses.filter(countsInTotal);
  const totalSpent = counted.reduce((n, s) => n + s.spentCents, 0);
  const upcomingBills = billsStillDue(db, month, now);
  const projection = projectMonthSpend(db, month, now, totalSpent + unbudgeted, upcomingBills);
  return {
    month,
    elapsed: monthElapsed(month, now),
    budgets: statuses,
    totalAvailableCents: counted.reduce((n, s) => n + s.availableCents, 0),
    totalSpentCents: totalSpent,
    unbudgetedSpentCents: unbudgeted,
    totalBudgetCents: getTotalBudget(db),
    allocatedCents: counted.reduce((n, s) => n + s.amountCents, 0),
    totalMonthSpentCents: totalSpent + unbudgeted,
    spendByCategory,
    upcomingBillsCents: upcomingBills,
    projectedMonthSpendCents: projection.projected,
    dailyVariableSpendCents: projection.daily,
  };
}

const PROJECTION_LOOKBACK_DAYS = 90;

/**
 * Month-end spending estimate that doesn't double count bills: what's already spent, plus
 * known recurring bills still due, plus your usual day-to-day spending for the days left.
 * "Usual" = average daily money out over the last 90 days, excluding transfers and anything
 * matching a recurring bill (those are already in the bills figure).
 */
export function projectMonthSpend(
  db: Db,
  month: string,
  now: Date,
  spentSoFar: number,
  billsStillDue: number,
): { projected: number; daily: number } {
  const today = nzDate(now);
  const cur = today.slice(0, 7);
  if (month < cur) return { projected: spentSoFar, daily: 0 };

  const daily = usualDailySpend(db, today);

  const daysLeft =
    month === cur ? daysInMonth(month) - Number(today.slice(8, 10)) : daysInMonth(month);
  const base = month === cur ? spentSoFar : 0;
  return { projected: base + billsStillDue + daily * daysLeft, daily };
}

/**
 * Your usual day-to-day spending per day: average money out over the last 90 days (or the
 * history available, at least two weeks), excluding transfers and anything matching an active
 * recurring bill, since those are forecast separately. Used by the month-end estimate and the
 * balance forecast.
 */
export function usualDailySpend(db: Db, today: string): number {
  const from = addDaysIso(today, -PROJECTION_LOOKBACK_DAYS);
  const rows = db
    .select({
      postedOn: transactions.postedOn,
      amountCents: transactions.amountCents,
      description: transactions.description,
      merchant: transactions.merchant,
    })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        eq(transactions.isTransfer, false),
        eq(transactions.isPending, false),
        sql`coalesce(${categories.type}, 'expense') <> 'transfer'`,
        sql`${transactions.amountCents} < 0`,
        gte(transactions.postedOn, from),
        sql`${transactions.postedOn} < ${today}`,
      ),
    )
    .all();
  if (rows.length === 0) return 0;
  const billKeys = new Set(
    db
      .select({ k: recurringEvents.matchKey, a: recurringEvents.amountCents })
      .from(recurringEvents)
      .where(eq(recurringEvents.isActive, true))
      .all()
      .filter((r) => r.k && r.a < 0)
      .map((r) => r.k!),
  );
  const variable = rows
    .filter((r) => !billKeys.has(matchKeyFor(r.description, r.merchant)))
    .reduce((s, r) => s - r.amountCents, 0);
  const earliest = rows.reduce((m, r) => (r.postedOn < m ? r.postedOn : m), today);
  const span = Math.max(14, Math.min(PROJECTION_LOOKBACK_DAYS, daysBetweenIso(earliest, today)));
  return Math.round(variable / span);
}

function addDaysIso(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function daysBetweenIso(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
