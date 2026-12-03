import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pushConfigSchema, type PushPayload } from '@finance/shared';
import { buildApp } from '../app';
import { currentMonth } from '../budgets/budget-calc';
import { loadConfig } from '../config';
import { nzDate } from '../lib/dates';
import { addDays } from '../recurring/schedule';
import { FakeAkahu, account, txn } from '../test/fake-akahu';
import type { PushSender } from './service';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const daysAgo = (n: number) => {
  const d = new Date(Date.now() - n * 864e5);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
};
// Today's date at midnight UTC = midday NZ: always this NZ month and never in the future.
// A moment ago, not midnight UTC on today's NZ date: before 1pm NZ time that is still in the
// future, and the sync (which fetches up to now) would skip it.
const todayIso = () => new Date(Date.now() - 1000).toISOString();

const sub = (n = 1) => ({
  endpoint: `https://push.example.com/send/device-${n}`,
  keys: { p256dh: 'BPublicKeyForTests', auth: 'authSecret' },
});

/** Records what would have been pushed; can simulate an expired subscription. */
function fakeSender(gone = new Set<string>()) {
  const sent: Array<{ endpoint: string; payload: PushPayload; subject: string }> = [];
  const sender: PushSender = async (subscription, payload, vapid) => {
    if (gone.has(subscription.endpoint))
      throw Object.assign(new Error('Gone'), { statusCode: 410 });
    sent.push({
      endpoint: subscription.endpoint,
      payload: JSON.parse(payload),
      subject: vapid.subject,
    });
  };
  return { sender, sent };
}

async function start(fake: FakeAkahu, sender: PushSender) {
  app = await buildApp({
    requireAuth: false,
    config: loadConfig({
      NODE_ENV: 'test',
      DB_PATH: ':memory:',
      VAPID_SUBJECT: 'mailto:test@example.com',
    }),
    akahuClient: fake.client(),
    pushSender: sender,
  });
  return app;
}

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app!.inject({ method, url, payload: payload as never });

function baseFake() {
  const fake = new FakeAkahu();
  fake.pageSize = 500;
  fake.state.accounts = [
    account('acc_1', { name: 'Everyday', balance: { currency: 'NZD', current: 5000 } }),
  ];
  return fake;
}

describe('push subscriptions and settings', () => {
  it('serves a stable VAPID public key and default preferences', async () => {
    const { sender } = fakeSender();
    await start(baseFake(), sender);
    const a = pushConfigSchema.parse((await call('GET', '/api/push')).json());
    const b = pushConfigSchema.parse((await call('GET', '/api/push')).json());
    expect(a.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(b.publicKey).toBe(a.publicKey);
    expect(a).toMatchObject({
      devices: 0,
      prefs: {
        largeTransactionCents: 20000,
        budgetAlerts: true,
        lowBalance: true,
        showDetails: true,
      },
    });
    // The private key never leaves the server.
    expect(JSON.stringify(a)).not.toMatch(/private/i);
  });

  it('subscribes (idempotently), unsubscribes and saves preferences', async () => {
    const { sender } = fakeSender();
    await start(baseFake(), sender);
    expect((await call('POST', '/api/push/subscribe', sub())).json()).toEqual({ devices: 1 });
    expect((await call('POST', '/api/push/subscribe', sub())).json()).toEqual({ devices: 1 });
    expect((await call('POST', '/api/push/subscribe', sub(2))).json()).toEqual({ devices: 2 });
    expect(
      (await call('POST', '/api/push/unsubscribe', { endpoint: sub().endpoint })).json(),
    ).toEqual({ devices: 1 });
    expect(
      (await call('POST', '/api/push/subscribe', { endpoint: 'not a url', keys: sub().keys }))
        .statusCode,
    ).toBe(400);

    const prefs = {
      largeTransactionCents: 50000,
      budgetAlerts: false,
      lowBalance: true,
      showDetails: false,
    };
    expect((await call('PUT', '/api/push/prefs', prefs)).json()).toEqual(prefs);
    expect((await call('GET', '/api/push')).json().prefs).toEqual(prefs);
    expect(
      (await call('PUT', '/api/push/prefs', { ...prefs, largeTransactionCents: -1 })).statusCode,
    ).toBe(400);
  });

  it('sends a test message and drops subscriptions that have expired', async () => {
    const { sender, sent } = fakeSender(new Set([sub(2).endpoint]));
    await start(baseFake(), sender);
    await call('POST', '/api/push/subscribe', sub(1));
    await call('POST', '/api/push/subscribe', sub(2));
    expect((await call('POST', '/api/push/test')).json()).toEqual({ sent: 1, removed: 1 });
    expect(sent[0]).toMatchObject({
      endpoint: sub(1).endpoint,
      subject: 'mailto:test@example.com',
      payload: { tag: 'test', url: '/' },
    });
    expect((await call('GET', '/api/push')).json().devices).toBe(1);
  });
});

describe('alerts after a sync', () => {
  it('notifies once for large new money out, with or without details', async () => {
    const fake = baseFake();
    fake.state.transactions = [
      txn('big', 'acc_1', daysAgo(1), -450, {
        description: 'NOEL LEEMING',
        merchant: { _id: 'm', name: 'Noel Leeming' },
      }),
      txn('small', 'acc_1', daysAgo(1), -12, { description: 'CAFE' }),
      txn('pay', 'acc_1', daysAgo(2), 3450, { description: 'SALARY' }),
    ];
    const { sender, sent } = fakeSender();
    await start(fake, sender);
    await call('POST', '/api/push/subscribe', sub());

    await call('POST', '/api/sync');
    const txnAlerts = sent.filter((s) => s.payload.tag.startsWith('txn-'));
    expect(txnAlerts).toHaveLength(1);
    expect(txnAlerts[0]!.payload).toMatchObject({
      title: 'Large transaction',
      body: '$450.00 at Noel Leeming',
    });

    // A re-sync of the same data doesn't repeat it.
    await call('POST', '/api/sync');
    expect(sent.filter((s) => s.payload.tag.startsWith('txn-'))).toHaveLength(1);

    // Without details, the lock screen shows no merchant or amount.
    await call('PUT', '/api/push/prefs', {
      largeTransactionCents: 20000,
      budgetAlerts: false,
      lowBalance: false,
      showDetails: false,
    });
    fake.state.transactions.push(
      txn('big2', 'acc_1', daysAgo(0), -300, { description: 'JB HI-FI' }),
    );
    await call('POST', '/api/sync');
    const last = sent.at(-1)!.payload;
    expect(last.body).not.toContain('JB HI-FI');
    expect(last.body).not.toContain('$300');
  });

  it('notifies at 85% and 100% of a budget, once each per month', async () => {
    const fake = baseFake();
    const grocery = {
      category: {
        _id: 'c',
        name: 'Supermarkets and grocery stores',
        groups: { personal_finance: { _id: 'g', name: 'Food' } },
      },
    };
    fake.state.transactions = [txn('g1', 'acc_1', todayIso(), -90, grocery)];
    const { sender, sent } = fakeSender();
    await start(fake, sender);
    await call('POST', '/api/push/subscribe', sub());
    await call('PUT', '/api/push/prefs', {
      largeTransactionCents: null,
      budgetAlerts: true,
      lowBalance: false,
      showDetails: true,
    });
    await call('POST', '/api/sync'); // categorises the groceries
    const groceries = (await call('GET', '/api/categories'))
      .json()
      .find((c: { name: string }) => c.name === 'Groceries').id;
    await call('POST', '/api/budgets', {
      categoryId: groceries,
      amountCents: 10000,
      startMonth: currentMonth(),
    });

    await call('POST', '/api/sync');
    let budget = sent.filter((s) => s.payload.tag.startsWith('budget-'));
    expect(budget).toHaveLength(1);
    expect(budget[0]!.payload).toMatchObject({
      title: 'Groceries budget at 90%',
      body: '$10.00 left of $100.00.',
      url: '/budgets',
    });

    await call('POST', '/api/sync');
    expect(sent.filter((s) => s.payload.tag.startsWith('budget-'))).toHaveLength(1);

    fake.state.transactions.push(
      txn('g2', 'acc_1', todayIso(), -20, { ...grocery, description: 'NEW WORLD' }),
    );
    await call('POST', '/api/sync');
    budget = sent.filter((s) => s.payload.tag.startsWith('budget-'));
    expect(budget).toHaveLength(2);
    expect(budget[1]!.payload.title).toBe('Groceries budget used up');
  });

  it('warns once about a forecast low balance, again if it gets earlier', async () => {
    const fake = baseFake();
    const { sender, sent } = fakeSender();
    await start(fake, sender);
    await call('POST', '/api/push/subscribe', sub());
    await call('PUT', '/api/push/prefs', {
      largeTransactionCents: null,
      budgetAlerts: false,
      lowBalance: true,
      showDetails: true,
    });
    const t = nzDate(new Date());
    // $5,000 now; $4,800 rent in 5 days takes Everyday below a $500 alert.
    await call('PUT', '/api/forecast/threshold', { amountCents: 50000 });
    await call('POST', '/api/recurring', {
      name: 'Rent',
      amountCents: -480000,
      frequency: 'monthly',
      anchorDate: addDays(t, 5),
    });

    await call('POST', '/api/sync');
    let low = sent.filter((s) => s.payload.tag === 'low-balance');
    expect(low).toHaveLength(1);
    expect(low[0]!.payload.body).toMatch(/Everyday is forecast to drop below \$500\.00 on /);

    await call('POST', '/api/sync');
    expect(sent.filter((s) => s.payload.tag === 'low-balance')).toHaveLength(1);

    // A new bill brings the problem forward: warn again.
    await call('POST', '/api/recurring', {
      name: 'Car',
      amountCents: -480000,
      frequency: 'monthly',
      anchorDate: addDays(t, 2),
    });
    await call('POST', '/api/sync');
    low = sent.filter((s) => s.payload.tag === 'low-balance');
    expect(low).toHaveLength(2);
  });

  it('does nothing (and records nothing) when no device is subscribed', async () => {
    const fake = baseFake();
    fake.state.transactions = [txn('big', 'acc_1', daysAgo(1), -450, { description: 'BIG SHOP' })];
    const { sender, sent } = fakeSender();
    await start(fake, sender);
    await call('POST', '/api/sync');
    expect(sent).toHaveLength(0);
    // Subscribing later still gets future alerts.
    await call('POST', '/api/push/subscribe', sub());
    fake.state.transactions.push(
      txn('big2', 'acc_1', daysAgo(0), -500, { description: 'BIGGER SHOP' }),
    );
    await call('POST', '/api/sync');
    expect(sent.map((s) => s.payload.body)).toEqual(['$500.00 at BIGGER SHOP']);
  });

  it('a failing push never fails the sync', async () => {
    const fake = baseFake();
    fake.state.transactions = [txn('big', 'acc_1', daysAgo(1), -450, { description: 'BIG SHOP' })];
    await start(fake, async () => {
      throw new Error('push service down');
    });
    await call('POST', '/api/push/subscribe', sub());
    const res = await call('POST', '/api/sync');
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('success');
  });
});
