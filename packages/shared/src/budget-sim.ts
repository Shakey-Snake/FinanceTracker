import type { BudgetMonth } from './budgets';

/**
 * "What if" budget simulation, shared by the web app (live preview) and tests.
 *
 * Changes take effect from the simulated month (matching how saving works: budget amounts
 * have a history, so the past and any rollover carried in are unaffected).
 */

export interface CategoryNode {
  id: number;
  parentId: number | null;
}

export interface BudgetChange {
  categoryId: number;
  /** New monthly amount; 0 or null removes the budget. */
  amountCents: number | null;
}

export interface SimRow {
  categoryId: number;
  isNew: boolean;
  removed: boolean;
  beforeAmountCents: number | null;
  afterAmountCents: number | null;
  spentCents: number;
  beforeRemainingCents: number | null;
  afterRemainingCents: number | null;
}

export interface SimTotals {
  /** Sum of category budget amounts this month (a parent counted once). */
  allocatedCents: number;
  /** Money available across budgets this month (amounts + rollover carried in). */
  availableCents: number;
  /** Spent in budgeted categories. */
  budgetedSpentCents: number;
  remainingCents: number;
  /** Total budget minus allocated (null if no total budget). */
  unallocatedCents: number | null;
  totalBudgetCents: number | null;
  /** Total budget minus all spending this month, budgeted or not. */
  totalRemainingCents: number | null;
}

export interface SimResult {
  rows: SimRow[];
  before: SimTotals;
  after: SimTotals;
  /** All spending this month (unchanged by budgets: it's what actually happened). */
  monthSpentCents: number;
  /** Spending at the current pace extrapolated to month end, plus known bills still due. */
  projectedMonthSpendCents: number;
}

interface Line {
  categoryId: number;
  amountCents: number;
  carriedCents: number;
}

function coverage(categoryId: number, categories: CategoryNode[]): number[] {
  return [categoryId, ...categories.filter((c) => c.parentId === categoryId).map((c) => c.id)];
}

function spentFor(categoryId: number, month: BudgetMonth, categories: CategoryNode[]): number {
  const net = coverage(categoryId, categories).reduce(
    (s, id) => s + (month.spendByCategory[String(id)] ?? 0),
    0,
  );
  return Math.max(0, net);
}

function totals(
  lines: Line[],
  month: BudgetMonth,
  categories: CategoryNode[],
  totalBudgetCents: number | null,
): SimTotals {
  const budgeted = new Set(lines.map((l) => l.categoryId));
  const parentOf = new Map(categories.map((c) => [c.id, c.parentId]));
  // A child whose parent also has a budget is already inside the parent's numbers.
  const counted = lines.filter((l) => {
    const p = parentOf.get(l.categoryId);
    return p === null || p === undefined || !budgeted.has(p);
  });
  const allocated = counted.reduce((s, l) => s + l.amountCents, 0);
  const available = counted.reduce((s, l) => s + l.amountCents + l.carriedCents, 0);
  const spent = counted.reduce((s, l) => s + spentFor(l.categoryId, month, categories), 0);
  return {
    allocatedCents: allocated,
    availableCents: available,
    budgetedSpentCents: spent,
    remainingCents: available - spent,
    totalBudgetCents,
    unallocatedCents: totalBudgetCents === null ? null : totalBudgetCents - allocated,
    totalRemainingCents:
      totalBudgetCents === null ? null : totalBudgetCents - month.totalMonthSpentCents,
  };
}

export function simulateBudgets(
  month: BudgetMonth,
  categories: CategoryNode[],
  changes: BudgetChange[],
  /** undefined = keep the current total budget; null = remove it. */
  newTotalBudgetCents?: number | null,
): SimResult {
  const beforeLines: Line[] = month.budgets.map((b) => ({
    categoryId: b.categoryId,
    amountCents: b.amountCents,
    carriedCents: b.carriedCents,
  }));
  const byCat = new Map(beforeLines.map((l) => [l.categoryId, l]));
  const changeMap = new Map(changes.map((c) => [c.categoryId, c.amountCents]));

  const afterLines: Line[] = [];
  const rows: SimRow[] = [];
  const allCats = new Set([...byCat.keys(), ...changeMap.keys()]);
  for (const categoryId of allCats) {
    const before = byCat.get(categoryId);
    const changed = changeMap.has(categoryId);
    const newAmount = changed ? changeMap.get(categoryId) || null : (before?.amountCents ?? null);
    const spent = spentFor(categoryId, month, categories);
    if (newAmount !== null) {
      afterLines.push({
        categoryId,
        amountCents: newAmount,
        carriedCents: before?.carriedCents ?? 0,
      });
    }
    rows.push({
      categoryId,
      isNew: !before && newAmount !== null,
      removed: !!before && newAmount === null,
      beforeAmountCents: before?.amountCents ?? null,
      afterAmountCents: newAmount,
      spentCents: spent,
      beforeRemainingCents: before ? before.amountCents + before.carriedCents - spent : null,
      afterRemainingCents:
        newAmount === null ? null : newAmount + (before?.carriedCents ?? 0) - spent,
    });
  }

  const totalAfter =
    newTotalBudgetCents === undefined ? month.totalBudgetCents : newTotalBudgetCents;
  return {
    rows: rows.sort((a, b) => a.categoryId - b.categoryId),
    before: totals(beforeLines, month, categories, month.totalBudgetCents),
    after: totals(afterLines, month, categories, totalAfter),
    monthSpentCents: month.totalMonthSpentCents,
    // Changing budgets doesn't change what you'll actually spend; the server's estimate stands.
    projectedMonthSpendCents: month.projectedMonthSpendCents,
  };
}
