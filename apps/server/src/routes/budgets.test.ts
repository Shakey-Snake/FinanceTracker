import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  budgetMonthSchema,
  budgetStatusSchema,
  categorySchema,
  dashboardSchema,
  type Category,
} from '@finance/shared';
import { buildApp } from '../app';
import { addMonths, currentMonth, daysInMonth, monthElapsed } from '../budgets/budget-calc';
import { loadConfig } from '../config';
import { FakeAkahu, account, txn } from '../test/fake-akahu';

let app: FastifyInstance;
let fake: FakeAkahu;
// The month under test is last month, so every test transaction is safely in the past
// (Akahu never returns future-dated transactions).
const m0 = addMonths(currentMonth(), -1);
const m1 = addMonths(m0, -1);
const m2 = addMonths(m0, -2);
// 00:00 UTC is midday in NZ, so this is unambiguously that calendar day there.
const on = (month: string, day = 10) => `${month}-${String(day).padStart(2, '0')}T00:00:00.000Z`;

const grocery = {
  category: {
    _id: 'c',
    name: 'Supermarkets and grocery stores',
    groups: { personal_finance: { _id: 'g', name: 'Food' } },
  },
};
const cafe = {
  category: {
    _id: 'c2',
    name: 'Restaurants',
    groups: { personal_finance: { _id: 'g', name: 'Food' } },
  },
};

beforeEach(async () => {
  fake = new FakeAkahu();
  fake.pageSize = 100;
  fake.state.accounts = [account('acc_1')];
  fake.state.transactions = [
    // This month: groceries 100 + 50, a 20 refund, eating out 30, an uncategorised 40,
    // salary 3000, and a 500 transfer to savings.
    txn('g1', 'acc_1', on(m0, 2), -100, grocery),
    txn('g2', 'acc_1', on(m0, 3), -50, grocery),
    txn('g3', 'acc_1', on(m0, 4), 20, grocery),
    txn('e1', 'acc_1', on(m0, 5), -30, cafe),
    txn('u1', 'acc_1', on(m0, 6), -40, { description: 'MYSTERY SHOP' }),
    txn('s1', 'acc_1', on(m0, 7), 3000, { description: 'SALARY' }),
    txn('x1', 'acc_1', on(m0, 8), -500, { description: 'TRANSFER TO SAVINGS' }),
    // Earlier months, for rollover.
    txn('g4', 'acc_1', on(m2), -80, grocery),
    txn('g5', 'acc_1', on(m1), -150, grocery),
  ];
  app = await buildApp({
    requireAuth: false,
    config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
    akahuClient: fake.client(),
  });
  expect((await app.inject({ method: 'POST', url: '/api/sync' })).statusCode).toBe(200);
  // Mark the savings transfer.
  const list = (await app.inject({ method: 'GET', url: '/api/transactions?q=transfer' })).json();
  await app.inject({
    method: 'PATCH',
    url: `/api/transactions/${list.items[0].id}`,
    payload: { isTransfer: true },
  });
});

afterEach(async () => {
  await app.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as never });

async function cat(name: string): Promise<Category> {
  const all = categorySchema.array().parse((await call('GET', '/api/categories')).json());
  return all.find((c) => c.name === name)!;
}

async function month(m = m0) {
  return budgetMonthSchema.parse((await call('GET', `/api/budgets?month=${m}`)).json());
}

describe('budgets', () => {
  it('tracks net spending against the amount, refunds included', async () => {
    const groceries = await cat('Groceries');
    const res = await call('POST', '/api/budgets', {
      categoryId: groceries.id,
      amountCents: 40000,
      startMonth: m0,
    });
    expect(res.statusCode).toBe(201);
    expect(budgetStatusSchema.parse((await month()).budgets[0])).toMatchObject({
      amountCents: 40000,
      availableCents: 40000,
      spentCents: 13000,
      remainingCents: 27000,
      progress: 0.325,
      startMonth: m0,
    });
  });

  it('a parent budget covers its sub-categories, without double-counting in totals', async () => {
    const food = await cat('Food & drink');
    const groceries = await cat('Groceries');
    await call('POST', '/api/budgets', { categoryId: food.id, amountCents: 60000, startMonth: m0 });
    await call('POST', '/api/budgets', {
      categoryId: groceries.id,
      amountCents: 40000,
      startMonth: m0,
    });

    const b = await month();
    expect(b.budgets.find((x) => x.categoryId === food.id)!.spentCents).toBe(16000);
    expect(b.totalAvailableCents).toBe(60000);
    expect(b.totalSpentCents).toBe(16000);
  });

  it('counts unbudgeted spending (incl. uncategorised) but never transfers or income', async () => {
    const groceries = await cat('Groceries');
    await call('POST', '/api/budgets', {
      categoryId: groceries.id,
      amountCents: 40000,
      startMonth: m0,
    });
    // Eating out 30 + uncategorised 40. Salary and the 500 transfer are excluded.
    expect((await month()).unbudgetedSpentCents).toBe(7000);
  });

  it('rolls unspent and overspent amounts forward from the start month', async () => {
    const groceries = await cat('Groceries');
    await call('POST', '/api/budgets', {
      categoryId: groceries.id,
      amountCents: 10000,
      rollover: true,
      startMonth: m2,
    });
    // m2: +100 − 80 = +20. m1: +100 − 150 = −50. Carried into m0: −30.
    const b = (await month()).budgets[0]!;
    expect(b).toMatchObject({ carriedCents: -3000, availableCents: 7000, spentCents: 13000 });
    expect(b.remainingCents).toBe(-6000);

    expect((await month(m1)).budgets[0]).toMatchObject({
      carriedCents: 2000,
      availableCents: 12000,
    });
    // Earlier months show the budget too (at its first amount), with nothing carried in: rollover
    // only counts from the start month.
    expect((await month(addMonths(m2, -1))).budgets[0]).toMatchObject({
      amountCents: 10000,
      carriedCents: 0,
      availableCents: 10000,
    });
  });

  it('without rollover each month starts fresh', async () => {
    const groceries = await cat('Groceries');
    await call('POST', '/api/budgets', {
      categoryId: groceries.id,
      amountCents: 10000,
      startMonth: m2,
    });
    expect((await month()).budgets[0]).toMatchObject({ carriedCents: 0, availableCents: 10000 });
  });

  it('updates and deletes', async () => {
    const groceries = await cat('Groceries');
    const created = (
      await call('POST', '/api/budgets', {
        categoryId: groceries.id,
        amountCents: 100,
        startMonth: m0,
      })
    ).json();
    const updated = await call('PATCH', `/api/budgets/${created.id}`, {
      amountCents: 50000,
      rollover: true,
    });
    expect(updated.json()).toMatchObject({ amountCents: 50000, rollover: true });
    expect((await call('DELETE', `/api/budgets/${created.id}`)).statusCode).toBe(204);
    expect((await month()).budgets).toHaveLength(0);
    expect((await call('DELETE', `/api/budgets/${created.id}`)).statusCode).toBe(404);
  });

  it('validates input', async () => {
    const groceries = await cat('Groceries');
    const salary = await cat('Salary & wages');
    expect(
      (await call('POST', '/api/budgets', { categoryId: salary.id, amountCents: 100 })).statusCode,
    ).toBe(400);
    expect(
      (
        await call('POST', '/api/budgets', {
          categoryId: groceries.id,
          amountCents: 0,
          startMonth: m0,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await call('POST', '/api/budgets', { categoryId: 9999, amountCents: 100 })).statusCode,
    ).toBe(400);
    await call('POST', '/api/budgets', {
      categoryId: groceries.id,
      amountCents: 100,
      startMonth: m0,
    });
    expect(
      (
        await call('POST', '/api/budgets', {
          categoryId: groceries.id,
          amountCents: 100,
          startMonth: m0,
        })
      ).statusCode,
    ).toBe(409);
    expect((await call('GET', '/api/budgets?month=2026-13')).statusCode).toBe(400);
  });

  it('deleting the category deletes its budget', async () => {
    const coffee = await cat('Coffee');
    await call('POST', '/api/budgets', { categoryId: coffee.id, amountCents: 100, startMonth: m0 });
    await call('DELETE', `/api/categories/${coffee.id}`);
    expect((await month()).budgets).toHaveLength(0);
  });
});

describe('month helpers', () => {
  it('handles month arithmetic and elapsed fraction', () => {
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(daysInMonth('2028-02')).toBe(29);
    expect(monthElapsed('2000-01')).toBe(1);
    expect(monthElapsed('2999-01')).toBe(0);
    const e = monthElapsed(currentMonth());
    expect(e).toBeGreaterThan(0);
    expect(e).toBeLessThanOrEqual(1);
  });
});

describe('dashboard', () => {
  it('summarises the month', async () => {
    const groceries = await cat('Groceries');
    await call('POST', '/api/budgets', {
      categoryId: groceries.id,
      amountCents: 40000,
      startMonth: m0,
    });
    const d = dashboardSchema.parse((await call('GET', `/api/dashboard?month=${m0}`)).json());
    expect(d.month).toBe(m0);
    expect(d.incomeCents).toBe(300000 + 2000);
    expect(d.spendingCents).toBe(10000 + 5000 + 3000 + 4000);
    expect(d.uncategorisedCount).toBe(2); // mystery shop + salary
    expect(d.recent).toHaveLength(5);
    expect(d.budgets.budgets).toHaveLength(1);
  });
});
