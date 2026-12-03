import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { forecastSchema, netWorthSchema, reportsSchema, categorySchema } from '@finance/shared';
import { buildApp } from '../app';
import { addMonths, currentMonth } from '../budgets/budget-calc';
import { loadConfig } from '../config';
import { balanceSnapshots } from '../db/schema';
import { nzDate } from '../lib/dates';
import { addDays, daysBetween } from '../recurring/schedule';
import { FakeAkahu, account, txn } from '../test/fake-akahu';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const today = () => nzDate(new Date());
/** Midnight UTC n days ago: midday in NZ, so the NZ calendar date is unambiguous. */
const daysAgo = (n: number) => {
  const d = new Date(Date.now() - n * 864e5);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
};

async function start(setup: (fake: FakeAkahu) => void) {
  const fake = new FakeAkahu();
  fake.pageSize = 500;
  setup(fake);
  app = await buildApp({
    requireAuth: false,
    config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
    akahuClient: fake.client(),
  });
  expect((await app.inject({ method: 'POST', url: '/api/sync' })).statusCode).toBe(200);
  return app;
}

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) =>
  app!.inject({ method, url, payload: payload as never });

describe('forecast', () => {
  const setupTwoAccounts = (fake: FakeAkahu) => {
    fake.state.accounts = [
      account('acc_1', {
        name: 'Everyday',
        type: 'CHECKING',
        balance: { currency: 'NZD', current: 1000 },
      }),
      account('acc_2', {
        name: 'Savings',
        type: 'SAVINGS',
        balance: { currency: 'NZD', current: 5000 },
      }),
      account('ks', {
        name: 'KiwiSaver',
        type: 'KIWISAVER',
        balance: { currency: 'NZD', current: 40000 },
      }),
    ];
    // $10 coffee every day for 30 days on Everyday: the usual day-to-day spending.
    for (let i = 1; i <= 30; i++)
      fake.state.transactions.push(txn(`c${i}`, 'acc_1', daysAgo(i), -10, { description: 'CAFE' }));
  };

  it('projects balances from recurring items and usual spending, per account and combined', async () => {
    await start(setupTwoAccounts);
    const t = today();
    await call('POST', '/api/recurring', {
      name: 'Rent',
      amountCents: -60000,
      frequency: 'weekly',
      anchorDate: addDays(t, 1),
    });
    await call('POST', '/api/recurring', {
      name: 'Pay',
      amountCents: 200000,
      frequency: 'fortnightly',
      anchorDate: addDays(t, 3),
    });
    const savingsId = (await call('GET', '/api/accounts'))
      .json()
      .find((a: { name: string }) => a.name === 'Savings').id;
    await call('POST', '/api/recurring', {
      name: 'Interest',
      amountCents: 1000,
      frequency: 'monthly',
      anchorDate: addDays(t, 2),
      accountId: savingsId,
    });

    const f = forecastSchema.parse((await call('GET', '/api/forecast?months=1')).json());
    const daily = f.assumptions.dailyVariableSpendCents;
    expect(daily).toBeGreaterThanOrEqual(950);
    expect(daily).toBeLessThanOrEqual(1050);

    // KiwiSaver isn't everyday money, so it's not in the cash-flow forecast.
    expect(f.accounts.map((a) => a.name).sort()).toEqual(['Everyday', 'Savings']);
    expect(f.accounts.find((a) => a.isDefault)!.name).toBe('Everyday');
    expect(f.assumptions.defaultAccountName).toBe('Everyday');
    expect(f.startBalanceCents).toBe(600000);
    expect(f.from).toBe(addDays(t, 1));
    expect(f.days).toHaveLength(daysBetween(f.from, f.to) + 1);

    const [d1, d2, d3] = f.days;
    expect(d1!.events.map((e) => e.name)).toEqual(['Rent']);
    expect(d1!.balanceCents).toBe(600000 - 60000 - daily);
    expect(d2!.balanceCents).toBe(d1!.balanceCents + 1000 - daily);
    expect(d2!.byAccount[String(savingsId)]).toBe(501000);
    expect(d3!.balanceCents).toBe(d2!.balanceCents + 200000 - daily);
    // Combined = sum of accounts every day.
    for (const d of f.days) {
      expect(Object.values(d.byAccount).reduce((s, v) => s + v, 0)).toBe(d.balanceCents);
    }
    expect(f.endBalanceCents).toBe(f.days.at(-1)!.balanceCents);
    expect(f.lowest.balanceCents).toBe(
      Math.min(...f.days.map((d) => d.balanceCents), f.startBalanceCents),
    );
  });

  it('warns about the first day below the threshold, overall and per account', async () => {
    await start(setupTwoAccounts);
    await call('POST', '/api/recurring', {
      name: 'Rent',
      amountCents: -60000,
      frequency: 'weekly',
      anchorDate: addDays(today(), 1),
    });
    // Everyday starts at $1,000; after rent on day 1 it's below $500.
    expect((await call('PUT', '/api/forecast/threshold', { amountCents: 50000 })).json()).toEqual({
      amountCents: 50000,
    });
    const f = forecastSchema.parse((await call('GET', '/api/forecast?months=3')).json());
    expect(f.thresholdCents).toBe(50000);
    expect(f.accounts.find((a) => a.name === 'Everyday')!.firstBelowThreshold).toBe(
      addDays(today(), 1),
    );
    expect(f.accounts.find((a) => a.name === 'Savings')!.firstBelowThreshold).toBeNull();
    // Combined ($6,000) runs out later: $600/week rent + ~$70/week coffee.
    expect(f.firstBelowThreshold).not.toBeNull();
    expect(f.firstBelowThreshold! > addDays(today(), 50)).toBe(true);

    await call('PUT', '/api/forecast/threshold', { amountCents: null });
    expect(forecastSchema.parse((await call('GET', '/api/forecast')).json()).thresholdCents).toBe(
      0,
    );
  });

  it('validates the period', async () => {
    await start(setupTwoAccounts);
    expect((await call('GET', '/api/forecast?months=5')).statusCode).toBe(400);
    expect(
      forecastSchema.parse((await call('GET', '/api/forecast?months=12')).json()).days.length,
    ).toBeGreaterThan(360);
  });
});

describe('net worth', () => {
  it('reconstructs bank balances backwards and uses snapshots for KiwiSaver', async () => {
    await start((fake) => {
      fake.state.accounts = [
        account('acc_1', {
          name: 'Everyday',
          type: 'CHECKING',
          balance: { currency: 'NZD', current: 1000 },
        }),
        account('cc', {
          name: 'Visa',
          type: 'CREDITCARD',
          balance: { currency: 'NZD', current: -300 },
        }),
        account('ks', {
          name: 'KiwiSaver',
          type: 'KIWISAVER',
          balance: { currency: 'NZD', current: 5000 },
        }),
      ];
      fake.state.transactions = [
        txn('a', 'acc_1', daysAgo(3), -100, { description: 'SHOP' }),
        txn('b', 'acc_1', daysAgo(10), 500, { description: 'PAY' }),
        // History goes back further than the period, so every weekly point is drawn.
        txn('old', 'acc_1', daysAgo(60), -1, { description: 'OLD' }),
      ];
    });
    const ksId = (await call('GET', '/api/accounts'))
      .json()
      .find((a: { name: string }) => a.name === 'KiwiSaver').id;
    app!.dbHandle.db
      .insert(balanceSnapshots)
      .values({ accountId: ksId, snapshotOn: addDays(today(), -20), balanceCents: 450000 })
      .run();

    const nw = netWorthSchema.parse((await call('GET', '/api/networth?months=1')).json());
    const at = (offset: number) => nw.points.find((p) => p.date === addDays(today(), -offset))!;
    expect(nw.points.at(-1)!.date).toBe(today());

    // Today: 1000 − 300 + 5000.
    expect(at(0)).toMatchObject({
      totalCents: 570000,
      assetsCents: 600000,
      liabilitiesCents: 30000,
    });
    // A week ago, before the $100 purchase: Everyday was $1,100; KiwiSaver at its 20-day-old snapshot.
    expect(at(7).totalCents).toBe(110000 - 30000 + 450000);
    // Two weeks ago, before the $500 pay too: Everyday $600.
    expect(at(14).totalCents).toBe(60000 - 30000 + 450000);
    // Before the first KiwiSaver snapshot it stays flat at that first value.
    expect(at(28).byAccount[String(ksId)]).toBe(450000);
    expect(nw.currentCents).toBe(570000);
    expect(nw.changeCents).toBe(570000 - nw.points[0]!.totalCents);

    // With a longer period than the history, the chart starts a week before the first transaction.
    const long = netWorthSchema.parse((await call('GET', '/api/networth?months=12')).json());
    expect(long.points[0]!.date >= addDays(today(), -67)).toBe(true);
    expect(long.points[0]!.date <= addDays(today(), -60)).toBe(true);
  });
});

describe('reports', () => {
  it('summarises a month: trend, categories (rolled up), comparison and merchants', async () => {
    const m1 = addMonths(currentMonth(), -1);
    const m2 = addMonths(currentMonth(), -2);
    const on = (m: string, day: number) => `${m}-${String(day).padStart(2, '0')}T00:00:00.000Z`;
    const grocery = {
      category: {
        _id: 'c',
        name: 'Supermarkets and grocery stores',
        groups: { personal_finance: { _id: 'g', name: 'Food' } },
      },
    };
    const restaurant = {
      category: {
        _id: 'r',
        name: 'Restaurants',
        groups: { personal_finance: { _id: 'g', name: 'Food' } },
      },
    };
    await start((fake) => {
      fake.state.accounts = [account('acc_1'), account('acc_2', { name: 'Savings' })];
      fake.state.transactions = [
        txn('g1', 'acc_1', on(m1, 2), -100, {
          ...grocery,
          description: 'COUNTDOWN PONSONBY',
          merchant: { _id: 'm', name: 'Countdown' },
        }),
        txn('g2', 'acc_1', on(m1, 9), -50, {
          ...grocery,
          description: 'COUNTDOWN METRO',
          merchant: { _id: 'm', name: 'Countdown' },
        }),
        txn('g3', 'acc_1', on(m1, 10), 20, {
          ...grocery,
          description: 'COUNTDOWN REFUND',
          merchant: { _id: 'm', name: 'Countdown' },
        }),
        txn('e1', 'acc_1', on(m1, 12), -30, { ...restaurant, description: 'CAFE HANOI' }),
        txn('u1', 'acc_1', on(m1, 14), -40, { description: 'MYSTERY SHOP' }),
        txn('s1', 'acc_1', on(m1, 15), 3000, { description: 'SALARY' }),
        txn('t_out', 'acc_1', on(m1, 16), -500, { description: 'TO SAVINGS' }),
        txn('t_in', 'acc_2', on(m1, 16), 500, { description: 'FROM EVERYDAY' }),
        txn('g4', 'acc_1', on(m2, 5), -80, { ...grocery, description: 'NEW WORLD' }),
        txn('e2', 'acc_1', on(m2, 6), -60, { ...restaurant, description: 'CAFE HANOI' }),
      ];
    });
    const food = categorySchema
      .array()
      .parse((await call('GET', '/api/categories')).json())
      .find((c) => c.name === 'Food & drink')!.id;

    const r = reportsSchema.parse((await call('GET', `/api/reports?month=${m1}&months=3`)).json());
    expect(r.trend.map((t) => t.month)).toEqual([addMonths(m1, -2), m2, m1]);
    // The $500 transfer (auto-paired) counts as neither income nor spending.
    expect(r.trend.at(-1)).toMatchObject({
      incomeCents: 302000,
      spendingCents: 22000,
      netCents: 280000,
    });
    expect(r.trend[1]).toMatchObject({ spendingCents: 14000 });

    // Groceries (net of the refund) + eating out roll up to Food & drink.
    expect(r.byCategory).toEqual([
      { categoryId: food, spentCents: 16000, share: 0.8 },
      { categoryId: null, spentCents: 4000, share: 0.2 },
    ]);
    expect(r.compare).toEqual(
      expect.arrayContaining([
        { categoryId: food, thisMonthCents: 16000, lastMonthCents: 14000, changeCents: 2000 },
        { categoryId: null, thisMonthCents: 4000, lastMonthCents: 0, changeCents: 4000 },
      ]),
    );
    expect(r.merchants[0]).toEqual({ name: 'Countdown', spentCents: 15000, count: 2 });
    // A past month compares whole months.
    expect(r.totals).toEqual({
      spentCents: 20000,
      lastMonthSpentCents: 14000,
      incomeCents: 302000,
      compareThroughDay: null,
    });

    // The current month compares against the same days of last month.
    const cur = reportsSchema.parse((await call('GET', '/api/reports')).json());
    expect(cur.totals.compareThroughDay).toBe(Number(today().slice(8, 10)));

    expect((await call('GET', '/api/reports?month=2026-13')).statusCode).toBe(400);
  });
});
