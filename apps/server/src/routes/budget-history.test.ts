import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { budgetMonthSchema, budgetPlanSchema, categorySchema } from '@finance/shared';
import { buildApp } from '../app';
import { addMonths, currentMonth, estimateMonthIncome } from '../budgets/budget-calc';
import { recurringEvents } from '../db/schema';
import { loadConfig } from '../config';
import { FakeAkahu, account, txn } from '../test/fake-akahu';

let app: FastifyInstance;
const m0 = currentMonth();
const m1 = addMonths(m0, -1);
const m2 = addMonths(m0, -2);
const on = (m: string) => `${m}-10T00:00:00.000Z`;
const grocery = {
  category: {
    _id: 'c',
    name: 'Supermarkets and grocery stores',
    groups: { personal_finance: { _id: 'g', name: 'Food' } },
  },
};

beforeEach(async () => {
  const fake = new FakeAkahu();
  fake.state.accounts = [account('acc_1')];
  fake.state.transactions = [
    txn('g2', 'acc_1', on(m2), -80, grocery),
    txn('g1', 'acc_1', on(m1), -150, grocery),
    txn('x1', 'acc_1', on(m1), -40, { description: 'MYSTERY' }),
    // Pay (uncategorised money in) and a refund in a spending category (not income).
    txn('p3', 'acc_1', on(addMonths(m0, -3)), 3000, { description: 'PAY ACME' }),
    txn('p2', 'acc_1', on(m2), 3000, { description: 'PAY ACME' }),
    txn('p1', 'acc_1', on(m1), 3300, { description: 'PAY ACME' }),
    txn('r1', 'acc_1', on(addMonths(m0, -3)), 20, grocery),
  ];
  app = await buildApp({
    requireAuth: false,
    config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
    akahuClient: fake.client(),
  });
  await app.inject({ method: 'POST', url: '/api/sync' });
});
afterEach(async () => {
  await app.close();
});

const call = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) => app.inject({ method, url, payload: payload as never });
const month = async (m: string) =>
  budgetMonthSchema.parse((await call('GET', `/api/budgets?month=${m}`)).json());
async function groceriesId() {
  return categorySchema
    .array()
    .parse((await call('GET', '/api/categories')).json())
    .find((c) => c.name === 'Groceries')!.id;
}

describe('budget amount history', () => {
  it('a changed amount applies from the chosen month; earlier months and carry are untouched', async () => {
    const created = (
      await call('POST', '/api/budgets', {
        categoryId: await groceriesId(),
        amountCents: 10000,
        rollover: true,
        startMonth: m2,
      })
    ).json();
    const carryBefore = (await month(m0)).budgets[0]!.carriedCents; // (100−80) + (100−150) = −30
    expect(carryBefore).toBe(-3000);

    await call('PATCH', `/api/budgets/${created.id}`, { amountCents: 20000 }); // from this month
    expect((await month(m0)).budgets[0]).toMatchObject({
      amountCents: 20000,
      carriedCents: -3000,
      availableCents: 17000,
    });
    expect((await month(m1)).budgets[0]!.amountCents).toBe(10000);

    // Back-dating the change to last month does change the carry.
    await call('PATCH', `/api/budgets/${created.id}`, { amountCents: 20000, fromMonth: m1 });
    expect((await month(m0)).budgets[0]!.carriedCents).toBe(2000 + 5000);
    // Changing it from a month before the budget started applies from then on.
    await call('PATCH', `/api/budgets/${created.id}`, { amountCents: 5000, fromMonth: '2000-01' });
    expect((await month(m2)).budgets[0]!.amountCents).toBe(5000);
    expect((await month('2000-01')).budgets[0]!.amountCents).toBe(5000);
  });

  it('earlier months use the first amount, even after it changes', async () => {
    const created = (
      await call('POST', '/api/budgets', {
        categoryId: await groceriesId(),
        amountCents: 10000,
        startMonth: m1,
      })
    ).json();
    await call('PATCH', `/api/budgets/${created.id}`, { amountCents: 20000 }); // from this month
    // m2 is before the budget was set up: it still shows, at the first amount.
    expect((await month(m2)).budgets[0]).toMatchObject({
      amountCents: 10000,
      spentCents: 8000,
      remainingCents: 2000,
    });
    expect((await month(m1)).budgets[0]!.amountCents).toBe(10000);
    expect((await month(m0)).budgets[0]!.amountCents).toBe(20000);
  });

  it('non-amount edits (rollover) leave the history alone', async () => {
    const created = (
      await call('POST', '/api/budgets', {
        categoryId: await groceriesId(),
        amountCents: 10000,
        startMonth: m2,
      })
    ).json();
    await call('PATCH', `/api/budgets/${created.id}`, { rollover: true });
    expect((await month(m1)).budgets[0]).toMatchObject({
      amountCents: 10000,
      rollover: true,
      carriedCents: 2000,
    });
  });
});

describe('total budget', () => {
  it('sets, reports and clears an overall monthly limit', async () => {
    await call('POST', '/api/budgets', {
      categoryId: await groceriesId(),
      amountCents: 20000,
      startMonth: m2,
    });
    expect((await call('PUT', '/api/budgets/total', { amountCents: 50000 })).json()).toEqual({
      amountCents: 50000,
    });

    const b = await month(m1);
    expect(b).toMatchObject({
      totalBudgetCents: 50000,
      allocatedCents: 20000,
      totalSpentCents: 15000,
      unbudgetedSpentCents: 4000,
      totalMonthSpentCents: 19000,
    });
    expect(b.spendByCategory).toMatchObject({ [String(await groceriesId())]: 15000, none: 4000 });

    await call('PUT', '/api/budgets/total', { amountCents: null });
    expect((await month(m1)).totalBudgetCents).toBeNull();
    expect((await call('PUT', '/api/budgets/total', { amountCents: -5 })).statusCode).toBe(400);
  });
});

describe('month-end projection', () => {
  it('uses usual day-to-day spending, excluding recurring bills, so bills are not double counted', async () => {
    const fake = new FakeAkahu();
    fake.pageSize = 500;
    fake.state.accounts = [account('acc_1')];
    const day = (n: number) => {
      const d = new Date(Date.now() - n * 864e5);
      d.setUTCHours(0, 0, 0, 0);
      return d.toISOString();
    };
    // $10 coffee every day for 30 days, and $650 rent every week.
    for (let i = 1; i <= 30; i++)
      fake.state.transactions.push(txn(`c${i}`, 'acc_1', day(i), -10, { description: 'CAFE' }));
    for (let i = 1; i <= 28; i += 7)
      fake.state.transactions.push(
        txn(`r${i}`, 'acc_1', day(i), -650, { description: 'RENT 12 SMITH ST' }),
      );
    const app2 = await buildApp({
      requireAuth: false,
      config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
      akahuClient: fake.client(),
    });
    await app2.inject({ method: 'POST', url: '/api/sync' });
    await app2.inject({
      method: 'POST',
      url: '/api/recurring',
      payload: {
        name: 'Rent',
        amountCents: -65000,
        frequency: 'weekly',
        anchorDate: day(1).slice(0, 10),
        matchKey: 'rent smith st',
      },
    });

    const b = budgetMonthSchema.parse(
      (await app2.inject({ method: 'GET', url: `/api/budgets?month=${m0}` })).json(),
    );
    // Only the coffee counts as day-to-day: $300 over ~30 days.
    expect(b.dailyVariableSpendCents).toBeGreaterThanOrEqual(950);
    expect(b.dailyVariableSpendCents).toBeLessThanOrEqual(1050);
    const today = Number(
      new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' }).slice(8, 10),
    );
    const daysLeft =
      new Date(Date.UTC(Number(m0.slice(0, 4)), Number(m0.slice(5, 7)), 0)).getUTCDate() - today;
    expect(b.projectedMonthSpendCents).toBe(
      b.totalMonthSpentCents + b.upcomingBillsCents + b.dailyVariableSpendCents * daysLeft,
    );
    // Past months: the projection is just what happened.
    const past = budgetMonthSchema.parse(
      (await app2.inject({ method: 'GET', url: `/api/budgets?month=${m1}` })).json(),
    );
    expect(past.projectedMonthSpendCents).toBe(past.totalMonthSpentCents);
    await app2.close();
  });
});

describe('budget plans', () => {
  const plans = async () =>
    budgetPlanSchema.array().parse((await call('GET', '/api/budgets/plans')).json());

  it('starts with one default plan that every month uses', async () => {
    const b = await month(m0);
    expect(b.plan).toEqual({ id: 1, name: 'Standard', isDefault: true });
    expect(b.planChosen).toBe(false);
    expect(await plans()).toEqual([{ id: 1, name: 'Standard', isDefault: true, budgetCount: 0 }]);
  });

  it('lets a month use another plan, with its own amounts and rollover', async () => {
    await call('POST', '/api/budgets', {
      categoryId: await groceriesId(),
      amountCents: 10000,
      rollover: true,
      startMonth: m2,
    });
    const xmas = (
      await call('POST', '/api/budgets/plans', { name: 'Christmas', copyFromPlanId: 1 })
    ).json();
    expect(xmas).toMatchObject({ name: 'Christmas', isDefault: false, budgetCount: 1 });

    const chosen = budgetMonthSchema.parse(
      (await call('PUT', '/api/budgets/plan-month', { month: m1, planId: xmas.id })).json(),
    );
    expect(chosen).toMatchObject({ plan: { name: 'Christmas' }, planChosen: true });
    const xmasBudget = chosen.budgets[0]!;
    await call('PATCH', `/api/budgets/${xmasBudget.id}`, { amountCents: 50000, fromMonth: m1 });

    expect((await month(m1)).budgets[0]).toMatchObject({ amountCents: 50000 });
    // This month is back on Standard: only Standard's months carry (m2: 100 − 80 = +20; m1
    // was on Christmas, so its overspend doesn't count here).
    const now = await month(m0);
    expect(now.plan.name).toBe('Standard');
    expect(now.budgets[0]).toMatchObject({ amountCents: 10000, carriedCents: 2000 });

    // Back to the default.
    await call('PUT', '/api/budgets/plan-month', { month: m1, planId: null });
    expect((await month(m1)).plan.name).toBe('Standard');
  });

  it('keeps budgets separate per plan', async () => {
    const groceries = await groceriesId();
    const xmas = (await call('POST', '/api/budgets/plans', { name: 'Christmas' })).json();
    expect(xmas.budgetCount).toBe(0);
    await call('POST', '/api/budgets', { categoryId: groceries, amountCents: 100 });
    // The same category in another plan is fine; twice in one plan isn't.
    const again = { categoryId: groceries, amountCents: 200, planId: xmas.id };
    expect((await call('POST', '/api/budgets', again)).statusCode).toBe(201);
    expect((await call('POST', '/api/budgets', again)).statusCode).toBe(409);
    expect((await call('POST', '/api/budgets/plans', { name: 'christmas' })).statusCode).toBe(409);
  });

  it("changes the default, and deletes plans that aren't the default", async () => {
    const xmas = (await call('POST', '/api/budgets/plans', { name: 'Christmas' })).json();
    await call('POST', '/api/budgets', { categoryId: await groceriesId(), amountCents: 100 });
    expect((await call('DELETE', '/api/budgets/plans/1')).statusCode).toBe(400);

    await call('PUT', '/api/budgets/plan-month', { month: m1, planId: 1 }); // = the default
    expect((await month(m1)).planChosen).toBe(false);

    const renamed = await call('PATCH', `/api/budgets/plans/${xmas.id}`, {
      name: 'Holidays',
      isDefault: true,
    });
    expect(renamed.json()).toMatchObject({ name: 'Holidays', isDefault: true });
    expect((await month(m0)).plan.name).toBe('Holidays');

    expect((await call('DELETE', '/api/budgets/plans/1')).statusCode).toBe(204);
    expect(await plans()).toEqual([
      { id: xmas.id, name: 'Holidays', isDefault: true, budgetCount: 0 },
    ]);
  });
});

describe('estimated income', () => {
  const db = () => app.dbHandle.db;
  // Early in this month (NZ), before any of its pay has arrived.
  const early = new Date(`${m0}-04T12:00:00.000Z`);

  it('past months: what came in (refunds in spending categories excluded)', async () => {
    expect(estimateMonthIncome(db(), addMonths(m0, -3), early)).toEqual({
      received: 300000,
      stillDue: 0,
      estimated: 300000,
      basis: 'actual',
    });
    expect((await month(m1)).incomeReceivedCents).toBe(330000);
  });

  it("without recurring income: about the last 3 months' average", () => {
    // (3000 + 3000 + 3300) / 3 = 3100.
    expect(estimateMonthIncome(db(), m0, early)).toEqual({
      received: 0,
      stillDue: 310000,
      estimated: 310000,
      basis: 'average',
    });
  });

  it('with recurring income: what came in plus what is still due', () => {
    db()
      .insert(recurringEvents)
      .values({ name: 'Pay', amountCents: 320000, frequency: 'monthly', anchorDate: `${m2}-20` })
      .run();
    expect(estimateMonthIncome(db(), m0, early)).toEqual({
      received: 0,
      stillDue: 320000,
      estimated: 320000,
      basis: 'recurring',
    });
  });
});
