import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { budgetMonthSchema, categorySchema } from '@finance/shared';
import { buildApp } from '../app';
import { addMonths, currentMonth } from '../budgets/budget-calc';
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

const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as never });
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
    // A fromMonth before the budget started is clamped to its start.
    await call('PATCH', `/api/budgets/${created.id}`, { amountCents: 5000, fromMonth: '2000-01' });
    expect((await month(m2)).budgets[0]!.amountCents).toBe(5000);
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
