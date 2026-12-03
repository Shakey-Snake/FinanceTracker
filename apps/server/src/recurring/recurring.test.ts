import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { recurringSchema, recurringSuggestionSchema, upcomingItemSchema } from '@finance/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { FakeAkahu, account, txn } from '../test/fake-akahu';
import { matchKeyFor } from './detect';
import {
  addMonthsClamped,
  monthlyEquivalent,
  nextOccurrence,
  occurrencesBetween,
} from './schedule';
import { billsStillDue, todayNz } from './service';

describe('schedule maths', () => {
  it('clamps month-end anchors without drifting', () => {
    expect(addMonthsClamped('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsClamped('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonthsClamped('2026-01-31', 2)).toBe('2026-03-31');
    expect(occurrencesBetween('2026-01-31', 'monthly', '2026-01-01', '2026-05-31')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
    ]);
  });

  it('steps weekly/fortnightly/quarterly/yearly and respects anchor and end date', () => {
    expect(occurrencesBetween('2026-11-02', 'fortnightly', '2026-11-01', '2026-12-31')).toEqual([
      '2026-11-02',
      '2026-11-16',
      '2026-11-30',
      '2026-12-14',
      '2026-12-28',
    ]);
    expect(
      occurrencesBetween('2026-11-02', 'weekly', '2026-11-01', '2026-12-31', '2026-11-20'),
    ).toEqual(['2026-11-02', '2026-11-09', '2026-11-16']);
    expect(nextOccurrence('2025-02-15', 'quarterly', '2026-12-02')).toBe('2027-02-15');
    expect(nextOccurrence('2020-06-01', 'yearly', '2026-12-02')).toBe('2027-06-01');
    // Anchor in the future: that's the first occurrence.
    expect(nextOccurrence('2027-03-10', 'monthly', '2026-12-02')).toBe('2027-03-10');
    expect(nextOccurrence('2026-01-05', 'monthly', '2026-12-02', '2026-11-30')).toBeNull();
  });

  it('converts to a monthly equivalent', () => {
    expect(monthlyEquivalent(-1200, 'weekly')).toBe(-5200);
    expect(monthlyEquivalent(-1000, 'fortnightly')).toBe(-2167);
    expect(monthlyEquivalent(-30000, 'quarterly')).toBe(-10000);
    expect(monthlyEquivalent(-120000, 'yearly')).toBe(-10000);
  });

  it('normalises payees for matching', () => {
    expect(matchKeyFor('SPOTIFY P1234', null)).toBe('spotify');
    expect(matchKeyFor('SPOTIFY P9876', null)).toBe('spotify');
    expect(matchKeyFor('MERCURY ENERGY DD 0042', null)).toBe('mercury energy dd');
    expect(matchKeyFor('POS 1234 W/D', 'Countdown')).toBe('countdown');
  });
});

// ---------------------------------------------------------------- API + detection

let app: FastifyInstance;
let fake: FakeAkahu;
const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString();

beforeEach(async () => {
  fake = new FakeAkahu();
  fake.pageSize = 500;
  fake.state.accounts = [account('acc_1')];
  const t: ReturnType<typeof txn>[] = [];
  // Monthly Netflix with a changing reference: should be detected.
  for (let i = 0; i < 6; i++) {
    t.push(
      txn(`nf${i}`, 'acc_1', daysAgo(5 + i * 30.4), -22.99, {
        description: `NETFLIX.COM ${1000 + i}`,
      }),
    );
  }
  // Fortnightly salary.
  for (let i = 0; i < 8; i++) {
    t.push(txn(`sal${i}`, 'acc_1', daysAgo(3 + i * 14), 3450, { description: 'ACME LTD SALARY' }));
  }
  // Power bill: monthly, amount varies within 25%.
  [168.3, 181.2, 150.75, 172, 160.4].forEach((amt, i) =>
    t.push(
      txn(`pw${i}`, 'acc_1', daysAgo(10 + i * 31), -amt, { description: 'MERCURY ENERGY DD' }),
    ),
  );
  // Irregular shopping: no schedule.
  [2, 3, 9, 25, 26, 40, 70].forEach((d, i) =>
    t.push(txn(`sh${i}`, 'acc_1', daysAgo(d), -50 - i * 13, { description: 'THE WAREHOUSE' })),
  );
  // A gym membership that stopped 4 months ago.
  for (let i = 0; i < 5; i++) {
    t.push(txn(`gym${i}`, 'acc_1', daysAgo(120 + i * 30), -60, { description: 'LES MILLS' }));
  }
  fake.state.transactions = t;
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

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as never });

async function suggestions() {
  return recurringSuggestionSchema
    .array()
    .parse((await call('GET', '/api/recurring/suggestions')).json());
}

describe('recurring detection', () => {
  it('finds regular bills and income, ignoring irregular and stopped series', async () => {
    const s = await suggestions();
    const byKey = Object.fromEntries(s.map((x) => [x.matchKey, x]));
    expect(Object.keys(byKey).sort()).toEqual([
      'acme ltd salary',
      'mercury energy dd',
      'netflix com',
    ]);

    expect(byKey['netflix com']).toMatchObject({
      frequency: 'monthly',
      amountCents: -2299,
      occurrences: 6,
    });
    expect(byKey['acme ltd salary']).toMatchObject({
      frequency: 'fortnightly',
      amountCents: 345000,
    });
    expect(byKey['mercury energy dd']!.frequency).toBe('monthly');
    expect(byKey['netflix com']!.confidence).toBe(1);
    expect(byKey['netflix com']!.nextDate >= todayNz()).toBe(true);
  });

  it('hides dismissed and already-tracked suggestions', async () => {
    await call('POST', '/api/recurring/suggestions/dismiss', { matchKey: 'netflix com' });
    const s = (await suggestions())[0]!;
    const created = await call('POST', '/api/recurring', {
      name: s.name,
      amountCents: s.amountCents,
      frequency: s.frequency,
      anchorDate: s.lastDate,
      matchKey: s.matchKey,
      source: 'detected',
    });
    expect(created.statusCode).toBe(201);
    const keys = (await suggestions()).map((x) => x.matchKey);
    expect(keys).not.toContain('netflix com');
    expect(keys).not.toContain(s.matchKey);
  });
});

describe('recurring CRUD and upcoming', () => {
  it('creates, lists with next date / monthly equivalent / last seen, updates and deletes', async () => {
    const res = await call('POST', '/api/recurring', {
      name: 'Netflix',
      amountCents: -2299,
      frequency: 'monthly',
      anchorDate: todayNz(),
      matchKey: 'netflix com',
    });
    const r = recurringSchema.parse(res.json());
    expect(r).toMatchObject({
      nextDate: todayNz(),
      monthlyEquivalentCents: -2299,
      source: 'manual',
    });
    expect(r.lastSeen).not.toBeNull();

    const paused = recurringSchema.parse(
      (await call('PATCH', `/api/recurring/${r.id}`, { isActive: false })).json(),
    );
    expect(paused.nextDate).toBeNull();

    expect((await call('DELETE', `/api/recurring/${r.id}`)).statusCode).toBe(204);
    expect((await call('GET', '/api/recurring')).json()).toEqual([]);
  });

  it('lists upcoming occurrences in order', async () => {
    await call('POST', '/api/recurring', {
      name: 'Rent',
      amountCents: -60000,
      frequency: 'weekly',
      anchorDate: todayNz(),
    });
    await call('POST', '/api/recurring', {
      name: 'Pay',
      amountCents: 345000,
      frequency: 'fortnightly',
      anchorDate: todayNz(),
    });
    const items = upcomingItemSchema
      .array()
      .parse((await call('GET', '/api/recurring/upcoming?days=14')).json());
    expect(items.filter((i) => i.name === 'Rent')).toHaveLength(3); // today, +7, +14
    expect(items.filter((i) => i.name === 'Pay')).toHaveLength(2);
    expect(items.map((i) => i.date)).toEqual([...items.map((i) => i.date)].sort());
  });

  it('counts bills still due this month for budgets', async () => {
    await call('POST', '/api/recurring', {
      name: 'Rent',
      amountCents: -60000,
      frequency: 'weekly',
      anchorDate: '2026-11-04',
    });
    await call('POST', '/api/recurring', {
      name: 'Pay',
      amountCents: 345000,
      frequency: 'weekly',
      anchorDate: '2026-11-04',
    });
    const db = app.dbHandle.db;
    // On 15 Nov 2026 (NZ): rent still due 18 and 25 Nov; income ignored.
    expect(billsStillDue(db, '2026-11', new Date('2026-11-15T01:00:00Z'))).toBe(120000);
    expect(billsStillDue(db, '2026-10', new Date('2026-11-15T01:00:00Z'))).toBe(0);
    // A future month counts every occurrence (Dec 2026 has 5 Wednesdays).
    expect(billsStillDue(db, '2026-12', new Date('2026-11-15T01:00:00Z'))).toBe(300000);
  });

  it('validates input', async () => {
    const base = { name: 'X', amountCents: -100, frequency: 'monthly', anchorDate: '2026-12-01' };
    expect((await call('POST', '/api/recurring', { ...base, amountCents: 0 })).statusCode).toBe(
      400,
    );
    expect((await call('POST', '/api/recurring', { ...base, frequency: 'daily' })).statusCode).toBe(
      400,
    );
    expect(
      (await call('POST', '/api/recurring', { ...base, anchorDate: '1/12/2026' })).statusCode,
    ).toBe(400);
    expect((await call('POST', '/api/recurring', { ...base, categoryId: 99999 })).statusCode).toBe(
      400,
    );
    expect((await call('PATCH', '/api/recurring/999', { name: 'Y' })).statusCode).toBe(404);
  });
});
