import { and, eq, gte, lte, sql } from 'drizzle-orm';
import type { Reports } from '@finance/shared';
import { addMonths } from '../budgets/budget-calc';
import type { Db } from '../db/client';
import { categories, transactions } from '../db/schema';
import { nzDate } from '../lib/dates';
import { matchKeyFor } from '../recurring/detect';

/** Transfers never count as income or spending (same rule as budgets and the dashboard). */
const notTransfer = and(
  eq(transactions.isTransfer, false),
  sql`coalesce(${categories.type}, 'expense') <> 'transfer'`,
);

function monthRange(from: string, to: string) {
  return and(gte(transactions.postedOn, `${from}-01`), lte(transactions.postedOn, `${to}-31`));
}

/** Net spending per top-level expense category in a month (uncategorised: money out only). */
function spendByTopCategory(
  db: Db,
  month: string,
  throughDay: number | null = null,
): Map<number | null, number> {
  const cats = db
    .select({ id: categories.id, parentId: categories.parentId, type: categories.type })
    .from(categories)
    .all();
  const parentOf = new Map(cats.map((c) => [c.id, c.parentId ?? c.id]));
  const typeOf = new Map(cats.map((c) => [c.id, c.type]));
  const rows = db
    .select({
      categoryId: transactions.categoryId,
      net: sql<number>`sum(${transactions.amountCents})`,
      out: sql<number>`sum(case when ${transactions.amountCents} < 0 then ${transactions.amountCents} else 0 end)`,
    })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        notTransfer,
        monthRange(month, month),
        throughDay === null
          ? undefined
          : lte(transactions.postedOn, `${month}-${String(throughDay).padStart(2, '0')}`),
      ),
    )
    .groupBy(transactions.categoryId)
    .all();

  const out = new Map<number | null, number>();
  for (const r of rows) {
    if (r.categoryId === null) {
      out.set(null, (out.get(null) ?? 0) - Number(r.out));
      continue;
    }
    if (typeOf.get(r.categoryId) !== 'expense') continue;
    const top = parentOf.get(r.categoryId)!;
    out.set(top, (out.get(top) ?? 0) - Number(r.net));
  }
  for (const [k, v] of out) if (v <= 0) out.delete(k);
  return out;
}

export function buildReports(db: Db, month: string, months: number, now = new Date()): Reports {
  // Part-way through the current month, compare like with like: the same days of last month.
  const today = nzDate(now);
  const throughDay = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : null;
  const first = addMonths(month, -(months - 1));
  const monthly = db
    .select({
      month: sql<string>`substr(${transactions.postedOn}, 1, 7)`,
      income: sql<number>`coalesce(sum(case when ${transactions.amountCents} > 0 then ${transactions.amountCents} end), 0)`,
      spending: sql<number>`coalesce(-sum(case when ${transactions.amountCents} < 0 then ${transactions.amountCents} end), 0)`,
    })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(notTransfer, monthRange(first, month)))
    .groupBy(sql`substr(${transactions.postedOn}, 1, 7)`)
    .all();
  const byMonth = new Map(monthly.map((m) => [m.month, m]));
  const trend: Reports['trend'] = [];
  for (let m = first; m <= month; m = addMonths(m, 1)) {
    const r = byMonth.get(m);
    const income = Number(r?.income ?? 0);
    const spending = Number(r?.spending ?? 0);
    trend.push({
      month: m,
      incomeCents: income,
      spendingCents: spending,
      netCents: income - spending,
    });
  }

  const thisMonth = spendByTopCategory(db, month);
  const lastMonth = spendByTopCategory(db, addMonths(month, -1), throughDay);
  const spent = [...thisMonth.values()].reduce((s, v) => s + v, 0);
  const lastSpent = [...lastMonth.values()].reduce((s, v) => s + v, 0);

  const byCategory = [...thisMonth]
    .map(([categoryId, spentCents]) => ({
      categoryId,
      spentCents,
      share: spent > 0 ? spentCents / spent : 0,
    }))
    .sort((a, b) => b.spentCents - a.spentCents);

  const compare = [...new Set([...thisMonth.keys(), ...lastMonth.keys()])]
    .map((categoryId) => {
      const a = thisMonth.get(categoryId) ?? 0;
      const b = lastMonth.get(categoryId) ?? 0;
      return { categoryId, thisMonthCents: a, lastMonthCents: b, changeCents: a - b };
    })
    .sort((x, y) => Math.abs(y.changeCents) - Math.abs(x.changeCents));

  // Top merchants: money out in the focus month, grouped by payee.
  const outflows = db
    .select({
      description: transactions.description,
      merchant: transactions.merchant,
      cents: transactions.amountCents,
    })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(notTransfer, monthRange(month, month), sql`${transactions.amountCents} < 0`))
    .all();
  const merchants = new Map<string, { name: string; spentCents: number; count: number }>();
  for (const o of outflows) {
    const key = matchKeyFor(o.description, o.merchant);
    const m = merchants.get(key) ?? { name: o.merchant ?? o.description, spentCents: 0, count: 0 };
    m.spentCents -= o.cents;
    m.count++;
    merchants.set(key, m);
  }

  return {
    month,
    trend,
    byCategory,
    compare,
    merchants: [...merchants.values()].sort((a, b) => b.spentCents - a.spentCents).slice(0, 10),
    totals: {
      spentCents: spent,
      lastMonthSpentCents: lastSpent,
      compareThroughDay: throughDay,
      incomeCents: trend.at(-1)?.incomeCents ?? 0,
    },
  };
}
