import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { budgetSuggestionsSchema, categorySchema } from '@finance/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { FakeAkahu, account, txn } from '../test/fake-akahu';
import { addMonths, currentMonth } from './budget-calc';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const cur = currentMonth();
const [m1, m2, m3] = [addMonths(cur, -3), addMonths(cur, -2), addMonths(cur, -1)];
const on = (m: string, day = 10) => `${m}-${String(day).padStart(2, '0')}T00:00:00.000Z`;
const enrich = (name: string, group: string) => ({
  category: { _id: name, name, groups: { personal_finance: { _id: group, name: group } } },
});
const grocery = enrich('Supermarkets and grocery stores', 'Food');
const restaurant = enrich('Restaurants', 'Food');
const cafe = enrich('Cafes', 'Food');
const fuel = enrich('Fuel stations', 'Transport');

async function start(transactions: ReturnType<typeof txn>[]) {
  const fake = new FakeAkahu();
  fake.pageSize = 500;
  fake.state.accounts = [account('acc_1')];
  fake.state.transactions = transactions;
  app = await buildApp({
    requireAuth: false,
    config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
    akahuClient: fake.client(),
  });
  await app.inject({ method: 'POST', url: '/api/sync' });
}

const call = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  app!.inject({ method, url, payload: payload as never });

async function ids() {
  const all = categorySchema.array().parse((await call('GET', '/api/categories')).json());
  const id = (name: string) => all.find((c) => c.name === name)!.id;
  return {
    food: id('Food & drink'),
    groceries: id('Groceries'),
    eatingOut: id('Eating out'),
    coffee: id('Coffee'),
    fuel: id('Fuel'),
  };
}

async function suggestions(months = 3) {
  return budgetSuggestionsSchema.parse(
    (await call('GET', `/api/budgets/suggestions?months=${months}`)).json(),
  );
}

const history = () => [
  // Groceries every month, with a refund: (380 + 400 + 400) / 3 = 393.33 → $400.
  txn('g1', 'acc_1', on(m1), -400, grocery),
  txn('g1r', 'acc_1', on(m1, 12), 20, grocery),
  txn('g2', 'acc_1', on(m2), -400, grocery),
  txn('g3', 'acc_1', on(m3), -400, grocery),
  // Eating out in only one of three months: not regular.
  txn('e1', 'acc_1', on(m2), -90, restaurant),
  // Coffee every month but tiny.
  txn('c1', 'acc_1', on(m1), -5, cafe),
  txn('c2', 'acc_1', on(m2), -5, cafe),
  txn('c3', 'acc_1', on(m3), -5, cafe),
  // This month's spending is ignored (the month isn't over).
  txn('g4', 'acc_1', `${cur}-01T00:00:00.000Z`, -999, grocery),
];

describe('budget suggestions', () => {
  it('averages the last complete months, rounds up to $10, and skips irregular or tiny spending', async () => {
    await start(history());
    const c = await ids();
    const s = await suggestions();
    expect(s.months).toEqual([m1, m2, m3]);
    expect(s.suggestions).toEqual([
      {
        categoryId: c.groceries,
        monthlyCents: [38000, 40000, 40000],
        averageCents: 39333,
        suggestedCents: 40000,
        currentBudgetCents: null,
      },
    ]);
  });

  it('always includes categories you already budget for, with the current amount', async () => {
    await start([...history(), txn('f3', 'acc_1', on(m3), -50, fuel)]);
    const c = await ids();
    await call('POST', '/api/budgets', { categoryId: c.fuel, amountCents: 15000 });
    const fuelRow = (await suggestions()).suggestions.find((x) => x.categoryId === c.fuel)!;
    // Only one month of fuel, but it's budgeted: shown so you can see $150 is generous.
    expect(fuelRow).toMatchObject({
      averageCents: 1667,
      suggestedCents: 2000,
      currentBudgetCents: 15000,
    });

    // A budget with no spending at all is left alone rather than cut to the minimum.
    await call('POST', '/api/budgets', { categoryId: c.eatingOut, amountCents: 15000 });
    await call('POST', '/api/budgets', { categoryId: (await ids()).coffee, amountCents: 1000 });
    const rows = (await suggestions()).suggestions.map((x) => x.categoryId);
    expect(rows).toContain(c.coffee); // tiny but non-zero, and budgeted: shown
    const takeaways = categorySchema
      .array()
      .parse((await call('GET', '/api/categories')).json())
      .find((x) => x.name === 'Takeaways')!.id;
    await call('POST', '/api/budgets', { categoryId: takeaways, amountCents: 15000 });
    expect((await suggestions()).suggestions.map((x) => x.categoryId)).not.toContain(takeaways);
  });

  it('a budgeted parent is suggested as a whole and its sub-categories are not repeated', async () => {
    await start(history());
    const c = await ids();
    await call('POST', '/api/budgets', { categoryId: c.food, amountCents: 50000 });
    const s = await suggestions();
    expect(s.suggestions.map((x) => x.categoryId)).toEqual([c.food]);
    // Groceries + eating out + coffee, all rolled into Food & drink.
    expect(s.suggestions[0]).toMatchObject({
      monthlyCents: [38500, 49500, 40500],
      averageCents: 42833,
      suggestedCents: 43000,
      currentBudgetCents: 50000,
    });
  });

  it('can look back 6 or 12 months, and validates the period', async () => {
    await start(history());
    expect((await suggestions(6)).months).toHaveLength(6);
    // Over 6 months groceries appear in only 3, which is still half: (380+400+400)/6.
    expect((await suggestions(6)).suggestions[0]).toMatchObject({
      averageCents: 19667,
      suggestedCents: 20000,
    });
    expect((await call('GET', '/api/budgets/suggestions?months=4')).statusCode).toBe(400);
  });
});
