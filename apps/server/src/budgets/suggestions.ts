import type { BudgetSuggestions } from '@finance/shared';
import type { Db } from '../db/client';
import { categories } from '../db/schema';
import { addMonths, computeBudgetMonth, currentMonth, netByMonthAndCategory } from './budget-calc';

/** Ignore categories you barely spend in. */
const MIN_AVERAGE_CENTS = 2000;
const ROUND_TO_CENTS = 1000; // round suggestions up to the next $10

/**
 * Suggests a monthly budget per expense category from your last `months` complete months:
 * the average net spending (refunds included, transfers excluded), rounded up to $10.
 *
 * - Only categories with spending in at least half of those months and an average of $20+.
 * - Categories that already have a budget are always included, with the current amount, so
 *   you can see whether it's realistic.
 * - A budgeted parent category is suggested as a whole (its sub-categories roll into it), and
 *   its sub-categories aren't suggested separately.
 */
export function suggestBudgets(db: Db, months: number, now = new Date()): BudgetSuggestions {
  const cur = currentMonth(now);
  const from = addMonths(cur, -months);
  const to = addMonths(cur, -1);
  const monthList: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) monthList.push(m);

  const cats = db
    .select({ id: categories.id, parentId: categories.parentId, type: categories.type })
    .from(categories)
    .all()
    .filter((c) => c.type === 'expense');
  const current = new Map(
    computeBudgetMonth(db, cur, now).budgets.map((b) => [b.categoryId, b.amountCents]),
  );
  const net = netByMonthAndCategory(db, from, to);

  const spendIn = (month: string, ids: number[]) => {
    const byCat = net.get(month);
    const sum = ids.reduce((s, id) => s + (byCat?.get(id) ?? 0), 0);
    return Math.max(0, -sum);
  };

  const out: BudgetSuggestions['suggestions'] = [];
  for (const c of cats) {
    // Covered by a budget on its parent: the parent's suggestion includes it.
    if (c.parentId !== null && current.has(c.parentId)) continue;
    const children = cats.filter((x) => x.parentId === c.id).map((x) => x.id);
    // A budgeted parent covers its children; an unbudgeted one stands for its own
    // (un-sub-categorised) spending only, since the children get their own suggestions.
    const ids = current.has(c.id) ? [c.id, ...children] : [c.id];
    const monthly = monthList.map((m) => spendIn(m, ids));
    const average = Math.round(monthly.reduce((s, v) => s + v, 0) / monthList.length);
    const activeMonths = monthly.filter((v) => v > 0).length;
    const budgeted = current.get(c.id) ?? null;

    const regular = activeMonths >= Math.ceil(monthList.length / 2) && average >= MIN_AVERAGE_CENTS;
    if (!regular && budgeted === null) continue;
    // No spending at all: nothing to base a suggestion on, so leave any budget as it is.
    if (average === 0) continue;
    out.push({
      categoryId: c.id,
      monthlyCents: monthly,
      averageCents: average,
      suggestedCents: Math.max(
        ROUND_TO_CENTS,
        Math.ceil(average / ROUND_TO_CENTS) * ROUND_TO_CENTS,
      ),
      currentBudgetCents: budgeted,
    });
  }
  out.sort((a, b) => b.suggestedCents - a.suggestedCents);
  return { months: monthList, suggestions: out };
}
