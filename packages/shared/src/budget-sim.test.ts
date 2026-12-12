import { describe, expect, it } from 'vitest';
import type { BudgetMonth, BudgetStatus } from './budgets';
import { simulateBudgets, type CategoryNode } from './budget-sim';

// Categories: Housing(1) > Rent(2); Food(10) > Groceries(11), Eating out(12); Fun(20).
const cats: CategoryNode[] = [
  { id: 1, parentId: null },
  { id: 2, parentId: 1 },
  { id: 10, parentId: null },
  { id: 11, parentId: 10 },
  { id: 12, parentId: 10 },
  { id: 20, parentId: null },
];

const status = (
  categoryId: number,
  amountCents: number,
  spentCents: number,
  carriedCents = 0,
): BudgetStatus => ({
  id: categoryId,
  categoryId,
  period: 'monthly',
  amountCents,
  rollover: carriedCents !== 0,
  startMonth: '2026-01',
  carriedCents,
  availableCents: amountCents + carriedCents,
  spentCents,
  remainingCents: amountCents + carriedCents - spentCents,
  progress: spentCents / (amountCents + carriedCents),
});

const month = (overrides: Partial<BudgetMonth> = {}): BudgetMonth => ({
  month: '2026-12',
  elapsed: 0.5,
  plan: { id: 1, name: 'Standard', isDefault: true },
  planChosen: false,
  plans: [{ id: 1, name: 'Standard', isDefault: true, budgetCount: 2 }],
  incomeReceivedCents: 0,
  incomeStillDueCents: 0,
  estimatedIncomeCents: 0,
  incomeEstimateBasis: 'recurring',
  budgets: [status(2, 200000, 200000), status(11, 60000, 30000, -5000)],
  totalAvailableCents: 255000,
  totalSpentCents: 230000,
  unbudgetedSpentCents: 20000,
  totalBudgetCents: 300000,
  allocatedCents: 260000,
  totalMonthSpentCents: 250000,
  spendByCategory: { '2': 200000, '11': 30000, '12': 15000, '20': 5000 },
  upcomingBillsCents: 40000,
  projectedMonthSpendCents: 610000,
  dailyVariableSpendCents: 5000,
  ...overrides,
});

describe('simulateBudgets', () => {
  it('shows the effect of raising rent from this month', () => {
    const r = simulateBudgets(month(), cats, [{ categoryId: 2, amountCents: 220000 }]);
    const rent = r.rows.find((x) => x.categoryId === 2)!;
    expect(rent).toMatchObject({
      beforeAmountCents: 200000,
      afterAmountCents: 220000,
      beforeRemainingCents: 0,
      afterRemainingCents: 20000,
      isNew: false,
    });
    expect(r.before).toMatchObject({ allocatedCents: 260000, unallocatedCents: 40000 });
    expect(r.after).toMatchObject({ allocatedCents: 280000, unallocatedCents: 20000 });
    // Total remaining against the overall budget depends on real spending, not allocations.
    expect(r.after.totalRemainingCents).toBe(50000);
  });

  it('keeps rollover carried in when the amount changes', () => {
    const r = simulateBudgets(month(), cats, [{ categoryId: 11, amountCents: 70000 }]);
    const g = r.rows.find((x) => x.categoryId === 11)!;
    expect(g.beforeRemainingCents).toBe(25000); // 60000 − 5000 carried − 30000
    expect(g.afterRemainingCents).toBe(35000);
  });

  it('adds a hypothetical budget using that category’s actual spending', () => {
    const r = simulateBudgets(month(), cats, [{ categoryId: 20, amountCents: 10000 }]);
    expect(r.rows.find((x) => x.categoryId === 20)).toMatchObject({
      isNew: true,
      spentCents: 5000,
      afterRemainingCents: 5000,
    });
    expect(r.after.allocatedCents).toBe(270000);
  });

  it('a new parent budget covers its children and isn’t double-counted', () => {
    const r = simulateBudgets(month(), cats, [{ categoryId: 10, amountCents: 100000 }]);
    expect(r.rows.find((x) => x.categoryId === 10)!.spentCents).toBe(45000);
    // Groceries (child of Food) no longer counts separately in totals.
    expect(r.after.allocatedCents).toBe(200000 + 100000);
  });

  it('removes a budget with 0 and can change or clear the total budget', () => {
    const r = simulateBudgets(month(), cats, [{ categoryId: 11, amountCents: 0 }], 350000);
    expect(r.rows.find((x) => x.categoryId === 11)).toMatchObject({
      removed: true,
      afterAmountCents: null,
    });
    expect(r.after).toMatchObject({
      allocatedCents: 200000,
      totalBudgetCents: 350000,
      unallocatedCents: 150000,
    });

    const cleared = simulateBudgets(month(), cats, [], null);
    expect(cleared.after).toMatchObject({
      totalBudgetCents: null,
      unallocatedCents: null,
      totalRemainingCents: null,
    });
  });

  it('passes through the server month-end projection (budgets do not change real spending)', () => {
    const r = simulateBudgets(month(), cats, [{ categoryId: 2, amountCents: 999999 }]);
    expect(r.projectedMonthSpendCents).toBe(610000);
    expect(r.monthSpentCents).toBe(250000);
  });
});
