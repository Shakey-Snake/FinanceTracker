import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  transactionPageSchema,
  transferDetectResultSchema,
  type Transaction,
} from '@finance/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { FakeAkahu, account, txn } from '../test/fake-akahu';

let app: FastifyInstance;
let fake: FakeAkahu;
// Midday UTC on a given number of days ago keeps the NZ calendar day unambiguous.
const daysAgo = (n: number) => {
  const d = new Date(Date.now() - n * 864e5);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
};

beforeEach(async () => {
  fake = new FakeAkahu();
  fake.pageSize = 100;
  fake.state.accounts = [
    account('acc_1', { name: 'Everyday' }),
    account('acc_2', { name: 'Savings' }),
  ];
  fake.state.transactions = [
    // A clean transfer: out of Everyday, into Savings a day later.
    txn('out1', 'acc_1', daysAgo(10), -500, { description: 'TO SAVINGS' }),
    txn('in1', 'acc_2', daysAgo(9), 500, { description: 'FROM EVERYDAY' }),
    // Same amount but same account: not a transfer.
    txn('a', 'acc_1', daysAgo(20), -80, { description: 'REFUND REVERSAL' }),
    txn('b', 'acc_1', daysAgo(20), 80, { description: 'REFUND' }),
    // Too far apart (5 days).
    txn('far_out', 'acc_1', daysAgo(30), -250, { description: 'TO SAVINGS' }),
    txn('far_in', 'acc_2', daysAgo(25), 250, { description: 'FROM EVERYDAY' }),
    // Two candidates: the closer one wins.
    txn('c_out', 'acc_1', daysAgo(40), -100, { description: 'TO SAVINGS' }),
    txn('c_in_far', 'acc_2', daysAgo(37), 100, { description: 'FROM EVERYDAY' }),
    txn('c_in_near', 'acc_2', daysAgo(40), 100, { description: 'FROM EVERYDAY' }),
    // Ordinary spending.
    txn('coffee', 'acc_1', daysAgo(2), -5.5, { description: 'COFFEE' }),
  ];
  app = await buildApp({
    requireAuth: false,
    config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
    akahuClient: fake.client(),
  });
  expect((await app.inject({ method: 'POST', url: '/api/sync' })).statusCode).toBe(200);
});

afterEach(async () => {
  await app.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as never });

async function all(): Promise<Record<string, Transaction>> {
  const items = transactionPageSchema.parse(
    (await call('GET', '/api/transactions?limit=200')).json(),
  ).items;
  const byAkahu: Record<string, Transaction> = {};
  for (const t of items) {
    const raw = fake.state.transactions.find(
      (r) =>
        r.description === t.description &&
        Math.round(Number(r.amount) * 100) === t.amountCents &&
        String(r.date).slice(0, 10) <= t.postedOn,
    );
    if (raw) byAkahu[String(raw._id)] = t;
  }
  return byAkahu;
}

describe('transfer detection during sync', () => {
  it('pairs opposite amounts across accounts within 3 days', async () => {
    const t = await all();
    expect(t.out1).toMatchObject({
      isTransfer: true,
      transferSource: 'auto',
      transferPairId: t.in1!.id,
    });
    expect(t.in1).toMatchObject({
      isTransfer: true,
      transferSource: 'auto',
      transferPairId: t.out1!.id,
    });
  });

  it('leaves same-account, far-apart and ordinary transactions alone', async () => {
    const t = await all();
    for (const k of ['a', 'b', 'far_out', 'far_in', 'coffee']) {
      expect(t[k]).toMatchObject({ isTransfer: false, transferPairId: null });
    }
  });

  it('prefers the closest date when several credits match', async () => {
    const t = await all();
    expect(t.c_out!.transferPairId).toBe(t.c_in_near!.id);
    expect(t.c_in_far!.isTransfer).toBe(false);
  });

  it('excludes paired transfers from spending and income', async () => {
    const t = await all();
    const month = t.out1!.postedOn.slice(0, 7);
    const page = transactionPageSchema.parse(
      (await call('GET', `/api/transactions?from=${month}-01&to=${month}-31&limit=200`)).json(),
    );
    const d = (await call('GET', `/api/dashboard?month=${month}`)).json();
    const out = (xs: Transaction[]) =>
      -xs.filter((x) => x.amountCents < 0).reduce((s, x) => s + x.amountCents, 0) || 0;
    const inc = (xs: Transaction[]) =>
      xs.filter((x) => x.amountCents > 0).reduce((s, x) => s + x.amountCents, 0);
    const nonTransfer = page.items.filter((x) => !x.isTransfer);
    expect(d.spendingCents).toBe(out(nonTransfer));
    expect(d.incomeCents).toBe(inc(nonTransfer));
    // And the $500 transfer really was there to exclude.
    expect(out(page.items) - out(nonTransfer)).toBeGreaterThanOrEqual(50000);
  });
});

describe('manual override', () => {
  it('un-marking one side un-pairs both, and later syncs respect it', async () => {
    let t = await all();
    await call('PATCH', `/api/transactions/${t.out1!.id}`, { isTransfer: false });
    t = await all();
    expect(t.out1).toMatchObject({
      isTransfer: false,
      transferSource: 'manual',
      transferPairId: null,
    });
    expect(t.in1).toMatchObject({
      isTransfer: false,
      transferSource: 'manual',
      transferPairId: null,
    });

    await call('POST', '/api/sync');
    await call('POST', '/api/transfers/detect', { dryRun: false });
    t = await all();
    expect(t.out1!.isTransfer).toBe(false);
  });

  it('marking manually records it as your decision', async () => {
    const t = await all();
    await call('PATCH', `/api/transactions/${t.coffee!.id}`, { isTransfer: true });
    expect((await all()).coffee).toMatchObject({ isTransfer: true, transferSource: 'manual' });
  });
});

describe('retroactive detection and clean-up', () => {
  it('previews then applies pairs via the API', async () => {
    // Simulate older data that never went through detection.
    app.dbHandle.sqlite
      .prepare(
        'UPDATE transactions SET is_transfer = 0, transfer_source = NULL, transfer_pair_id = NULL',
      )
      .run();
    const dry = transferDetectResultSchema.parse(
      (await call('POST', '/api/transfers/detect', {})).json(),
    );
    expect(dry.dryRun).toBe(true);
    expect(dry.pairs).toHaveLength(2);
    expect(dry.pairs[0]).toMatchObject({ outAccount: 'Everyday', inAccount: 'Savings' });
    expect((await all()).out1!.isTransfer).toBe(false);

    await call('POST', '/api/transfers/detect', { dryRun: false });
    expect((await all()).out1!.isTransfer).toBe(true);
  });

  it('un-pairs the survivor when Akahu deletes one side', async () => {
    fake.state.transactions = fake.state.transactions.filter((r) => r._id !== 'in1');
    const res = (await call('POST', '/api/sync')).json();
    expect(res.removed).toBe(1);
    expect((await all()).out1).toMatchObject({
      isTransfer: false,
      transferSource: null,
      transferPairId: null,
    });
  });
});
