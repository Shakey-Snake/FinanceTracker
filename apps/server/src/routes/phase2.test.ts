import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  applyRulesResultSchema,
  categorySchema,
  ruleSchema,
  rulePreviewSchema,
  transactionPageSchema,
  transactionSchema,
  type Category,
  type Transaction,
} from '@finance/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { FakeAkahu, account, pendingTxn, txn } from '../test/fake-akahu';

let app: FastifyInstance;
let fake: FakeAkahu;

const groceriesEnrichment = {
  merchant: { _id: 'm1', name: 'Countdown' },
  category: {
    _id: 'c1',
    name: 'Supermarkets and grocery stores',
    groups: { personal_finance: { _id: 'g', name: 'Food' } },
  },
};

beforeEach(async () => {
  fake = new FakeAkahu();
  fake.pageSize = 100;
  const recent = (daysAgo: number) => new Date(Date.now() - daysAgo * 864e5).toISOString();
  fake.state.accounts = [
    account('acc_1', { name: 'Everyday' }),
    account('acc_2', { name: 'Visa' }),
  ];
  fake.state.transactions = [
    txn('t1', 'acc_1', recent(1), -45.2, {
      description: 'COUNTDOWN PONSONBY',
      ...groceriesEnrichment,
    }),
    txn('t2', 'acc_1', recent(2), -12.0, { description: 'Z ENERGY NEWMARKET' }),
    txn('t3', 'acc_1', recent(3), 3200, { description: 'ACME LTD SALARY' }),
    txn('t4', 'acc_2', recent(4), -15.99, { description: 'NETFLIX.COM' }),
    txn('t5', 'acc_2', recent(5), -8.5, { description: 'COUNTDOWN METRO', ...groceriesEnrichment }),
    txn('t6', 'acc_1', recent(40), -120, { description: 'MERCURY ENERGY' }),
  ];
  fake.state.pending = [pendingTxn('acc_1', recent(0), -5.5, 'CAFE 100% COFFEE')];
  app = await buildApp({
    requireAuth: false,
    config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
    akahuClient: fake.client(),
  });
  await sync();
});

afterEach(async () => {
  await app.close();
});

async function sync() {
  const res = await app.inject({ method: 'POST', url: '/api/sync' });
  expect(res.statusCode).toBe(200);
}

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({ method, url, payload: payload as never });
}

async function categories(): Promise<Category[]> {
  return categorySchema.array().parse((await call('GET', '/api/categories')).json());
}

async function cat(name: string): Promise<Category> {
  const c = (await categories()).find((x) => x.name === name);
  if (!c) throw new Error(`no category ${name}`);
  return c;
}

async function list(query = ''): Promise<Transaction[]> {
  const res = await call('GET', `/api/transactions${query}`);
  expect(res.statusCode).toBe(200);
  return transactionPageSchema.parse(res.json()).items;
}

async function byDesc(description: string): Promise<Transaction> {
  const t = (await list(`?limit=200`)).find((x) => x.description === description);
  if (!t) throw new Error(`no txn ${description}`);
  return t;
}

describe('categories', () => {
  it('seeds a two-level NZ category tree once', async () => {
    const all = await categories();
    const food = all.find((c) => c.name === 'Food & drink')!;
    const groceries = all.find((c) => c.name === 'Groceries')!;
    expect(food).toMatchObject({ parentId: null, type: 'expense', systemKey: 'food' });
    expect(groceries).toMatchObject({ parentId: food.id, type: 'expense' });
    expect(all.filter((c) => c.type === 'income').length).toBeGreaterThan(1);
    expect(all.length).toBeGreaterThan(40);
  });

  it('creates sub-categories that inherit type and colour', async () => {
    const food = await cat('Food & drink');
    const res = await call('POST', '/api/categories', {
      name: 'Bakery',
      parentId: food.id,
      type: 'income', // ignored: inherits parent
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: 'Bakery', type: 'expense', colour: food.colour });
  });

  it('rejects duplicate names and a third level', async () => {
    const food = await cat('Food & drink');
    const groceries = await cat('Groceries');
    expect(
      (
        await call('POST', '/api/categories', {
          name: 'groceries',
          parentId: food.id,
          type: 'expense',
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await call('POST', '/api/categories', {
          name: 'Organic',
          parentId: groceries.id,
          type: 'expense',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('refuses to delete a category that has sub-categories', async () => {
    const food = await cat('Food & drink');
    const res = await call('DELETE', `/api/categories/${food.id}`);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('HAS_CHILDREN');
  });

  it('deleting a category uncategorises its transactions', async () => {
    const subs = await cat('Subscriptions & streaming');
    const t4 = await byDesc('NETFLIX.COM');
    await call('PATCH', `/api/transactions/${t4.id}`, { categoryId: subs.id });

    expect((await call('DELETE', `/api/categories/${subs.id}`)).statusCode).toBe(204);
    expect(await byDesc('NETFLIX.COM')).toMatchObject({ categoryId: null, categorySource: null });
  });

  it('merges transactions and rules into the target', async () => {
    const coffee = await cat('Coffee');
    const eatingOut = await cat('Eating out');
    const t2 = await byDesc('Z ENERGY NEWMARKET');
    await call('PATCH', `/api/transactions/${t2.id}`, { categoryId: coffee.id });
    await call('POST', '/api/rules', {
      matchField: 'description',
      matchType: 'contains',
      matchValue: 'cafe',
      categoryId: coffee.id,
    });

    const res = await call('POST', `/api/categories/${coffee.id}/merge`, {
      targetId: eatingOut.id,
    });
    expect(res.statusCode).toBe(200);
    expect((await categories()).some((c) => c.id === coffee.id)).toBe(false);
    expect((await byDesc('Z ENERGY NEWMARKET')).categoryId).toBe(eatingOut.id);
    const rules = ruleSchema.array().parse((await call('GET', '/api/rules')).json());
    expect(rules[0]!.categoryId).toBe(eatingOut.id);
  });

  it('merging a parent moves its sub-categories', async () => {
    const family = await cat('Family & education');
    const lifestyle = await cat('Lifestyle');
    await call('POST', `/api/categories/${family.id}/merge`, { targetId: lifestyle.id });
    expect((await cat('Pets')).parentId).toBe(lifestyle.id);
  });
});

describe('automatic categorisation during sync', () => {
  it('falls back to Akahu enrichment when no rule matches', async () => {
    const groceries = await cat('Groceries');
    expect(await byDesc('COUNTDOWN PONSONBY')).toMatchObject({
      categoryId: groceries.id,
      categorySource: 'akahu',
    });
    expect((await byDesc('Z ENERGY NEWMARKET')).categoryId).toBeNull();
  });

  it('applies existing rules to newly synced transactions', async () => {
    const fuel = await cat('Fuel');
    await call('POST', '/api/rules', {
      matchField: 'description',
      matchType: 'regex',
      matchValue: '^(z|bp|mobil) ',
      categoryId: fuel.id,
    });
    fake.state.transactions.push(
      txn('t7', 'acc_1', new Date().toISOString(), -80, { description: 'BP CONNECT GREENLANE' }),
    );
    await sync();
    expect(await byDesc('BP CONNECT GREENLANE')).toMatchObject({
      categoryId: fuel.id,
      categorySource: 'rule',
    });
  });

  it('never overrides a manual category on re-sync', async () => {
    const eatingOut = await cat('Eating out');
    const t1 = await byDesc('COUNTDOWN PONSONBY');
    await call('PATCH', `/api/transactions/${t1.id}`, { categoryId: eatingOut.id });

    // Akahu updates the enrichment; our manual choice must survive.
    fake.state.transactions[0] = {
      ...fake.state.transactions[0],
      updated_at: new Date().toISOString(),
    };
    await sync();
    expect(await byDesc('COUNTDOWN PONSONBY')).toMatchObject({
      categoryId: eatingOut.id,
      categorySource: 'manual',
    });
  });
});

describe('rules', () => {
  it('previews an unsaved rule', async () => {
    const groceries = await cat('Groceries');
    const res = await call('POST', '/api/rules/preview', {
      matchField: 'description',
      matchType: 'contains',
      matchValue: 'countdown',
      categoryId: groceries.id,
    });
    const preview = rulePreviewSchema.parse(res.json());
    expect(preview).toMatchObject({ matched: 2, manual: 0, alreadyInCategory: 2 });
    expect(preview.sample.map((s) => s.description).sort()).toEqual([
      'COUNTDOWN METRO',
      'COUNTDOWN PONSONBY',
    ]);
  });

  it('dry-run apply previews changes without writing, then apply writes', async () => {
    const subs = await cat('Subscriptions & streaming');
    await call('POST', '/api/rules', {
      matchField: 'description',
      matchType: 'equals',
      matchValue: 'netflix.com',
      categoryId: subs.id,
    });
    // Creating a rule is not retroactive by itself.
    expect((await byDesc('NETFLIX.COM')).categoryId).toBeNull();

    const dry = applyRulesResultSchema.parse((await call('POST', '/api/rules/apply', {})).json());
    expect(dry).toMatchObject({ dryRun: true, changed: 1 });
    expect(dry.changes[0]).toMatchObject({ description: 'NETFLIX.COM', toCategoryId: subs.id });
    expect((await byDesc('NETFLIX.COM')).categoryId).toBeNull();

    const real = applyRulesResultSchema.parse(
      (await call('POST', '/api/rules/apply', { dryRun: false })).json(),
    );
    expect(real.changed).toBe(1);
    expect(await byDesc('NETFLIX.COM')).toMatchObject({
      categoryId: subs.id,
      categorySource: 'rule',
    });
  });

  it('rules beat Akahu, priority decides between rules, manual is skipped', async () => {
    const groceries = await cat('Groceries');
    const eatingOut = await cat('Eating out');
    const coffee = await cat('Coffee');
    const metro = (
      await call('POST', '/api/rules', {
        matchField: 'description',
        matchType: 'contains',
        matchValue: 'countdown metro',
        categoryId: eatingOut.id,
      })
    ).json();
    const general = (
      await call('POST', '/api/rules', {
        matchField: 'description',
        matchType: 'contains',
        matchValue: 'countdown',
        categoryId: coffee.id,
      })
    ).json();
    const t1 = await byDesc('COUNTDOWN PONSONBY');
    await call('PATCH', `/api/transactions/${t1.id}`, { categoryId: groceries.id });

    await call('POST', '/api/rules/apply', { dryRun: false });
    expect((await byDesc('COUNTDOWN METRO')).categoryId).toBe(eatingOut.id);
    expect(await byDesc('COUNTDOWN PONSONBY')).toMatchObject({
      categoryId: groceries.id,
      categorySource: 'manual',
    });

    // Put the general rule first: it now wins for METRO.
    const reorder = await call('POST', '/api/rules/reorder', { ids: [general.id, metro.id] });
    expect(reorder.statusCode).toBe(200);
    await call('POST', '/api/rules/apply', { dryRun: false });
    expect((await byDesc('COUNTDOWN METRO')).categoryId).toBe(coffee.id);
  });

  it('amount range restricts matches', async () => {
    const groceries = await cat('Groceries');
    const res = await call('POST', '/api/rules/preview', {
      matchField: 'description',
      matchType: 'contains',
      matchValue: 'countdown',
      amountMinCents: -2000,
      amountMaxCents: 0,
      categoryId: groceries.id,
    });
    expect(res.json().matched).toBe(1); // only the $8.50 one
  });

  it('deleting a rule re-categorises its transactions', async () => {
    const coffee = await cat('Coffee');
    const groceries = await cat('Groceries');
    const rule = (
      await call('POST', '/api/rules', {
        matchField: 'description',
        matchType: 'contains',
        matchValue: 'countdown',
        categoryId: coffee.id,
      })
    ).json();
    await call('POST', '/api/rules/apply', { dryRun: false });
    expect((await byDesc('COUNTDOWN METRO')).categoryId).toBe(coffee.id);

    expect((await call('DELETE', `/api/rules/${rule.id}`)).statusCode).toBe(204);
    // Back to the Akahu fallback.
    expect(await byDesc('COUNTDOWN METRO')).toMatchObject({
      categoryId: groceries.id,
      categorySource: 'akahu',
    });
  });

  it('validates regex, ranges, categories and reorder input', async () => {
    const groceries = await cat('Groceries');
    const base = { matchField: 'description', matchType: 'regex', categoryId: groceries.id };
    expect((await call('POST', '/api/rules', { ...base, matchValue: '([' })).statusCode).toBe(400);
    expect(
      (
        await call('POST', '/api/rules', {
          ...base,
          matchType: 'contains',
          matchValue: 'x',
          amountMinCents: 10,
          amountMaxCents: -10,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await call('POST', '/api/rules', { ...base, matchValue: 'x', categoryId: 99999 }))
        .statusCode,
    ).toBe(400);
    expect((await call('POST', '/api/rules/reorder', { ids: [12345] })).statusCode).toBe(400);

    // Switching an existing contains-rule to regex validates the merged rule.
    const r = (
      await call('POST', '/api/rules', { ...base, matchType: 'contains', matchValue: '(' })
    ).json();
    expect((await call('PATCH', `/api/rules/${r.id}`, { matchType: 'regex' })).statusCode).toBe(
      400,
    );
  });
});

describe('transactions', () => {
  it('lists newest first with account names and totals', async () => {
    const res = transactionPageSchema.parse((await call('GET', '/api/transactions')).json());
    expect(res.total).toBe(7);
    expect(res.items[0]!.description).toBe('CAFE 100% COFFEE'); // pending, today
    expect(res.items[0]).toMatchObject({ isPending: true, accountName: 'Everyday' });
    expect(res.sumCents).toBe(-4520 - 1200 + 320000 - 1599 - 850 - 12000 - 550);
  });

  it('paginates with a stable cursor and no duplicates', async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = transactionPageSchema.parse(
        (await call('GET', `/api/transactions?limit=2${cursor ? `&cursor=${cursor}` : ''}`)).json(),
      );
      seen.push(...res.items.map((i) => i.id));
      cursor = res.nextCursor;
      if (pages > 0) expect(res.total).toBeNull();
      pages++;
    } while (cursor);
    expect(pages).toBe(4);
    expect(new Set(seen).size).toBe(7);
  });

  it('filters by search text (escaping LIKE wildcards), account, direction and amount', async () => {
    expect((await list('?q=countdown')).length).toBe(2);
    expect((await list('?q=100%25')).map((t) => t.description)).toEqual(['CAFE 100% COFFEE']);
    expect((await list('?q=_')).length).toBe(0);
    const visa = (await list()).find((t) => t.accountName === 'Visa')!.accountId;
    expect((await list(`?accountId=${visa}`)).length).toBe(2);
    expect((await list('?direction=in')).map((t) => t.description)).toEqual(['ACME LTD SALARY']);
    expect((await list('?direction=out&minAbsCents=1500&maxAbsCents=5000')).length).toBe(2);
    expect((await list('?pending=only')).length).toBe(1);
    expect((await list('?pending=exclude')).length).toBe(6);
  });

  it('filters by date range on the NZ calendar date', async () => {
    const all = await list('?limit=200');
    const oldest = all[all.length - 1]!;
    expect((await list(`?to=${oldest.postedOn}`)).map((t) => t.id)).toEqual([oldest.id]);
    expect((await list(`?from=${oldest.postedOn}`)).length).toBe(7);
  });

  it('filters by category, where a parent includes its children, and by uncategorised', async () => {
    const food = await cat('Food & drink');
    const groceries = await cat('Groceries');
    expect((await list(`?categoryId=${groceries.id}`)).length).toBe(2);
    expect((await list(`?categoryId=${food.id}`)).length).toBe(2);
    const none = await list('?categoryId=none');
    expect(none.every((t) => t.categoryId === null)).toBe(true);
    expect(none.length).toBe(5);
  });

  it('edits notes, transfer flag and category; null category returns to automatic', async () => {
    const eatingOut = await cat('Eating out');
    const groceries = await cat('Groceries');
    const t1 = await byDesc('COUNTDOWN PONSONBY');

    const edited = transactionSchema.parse(
      (
        await call('PATCH', `/api/transactions/${t1.id}`, {
          categoryId: eatingOut.id,
          notes: '  lunch  ',
          isTransfer: true,
        })
      ).json(),
    );
    expect(edited).toMatchObject({
      categoryId: eatingOut.id,
      categorySource: 'manual',
      notes: 'lunch',
      isTransfer: true,
    });

    const reset = (await call('PATCH', `/api/transactions/${t1.id}`, { categoryId: null })).json();
    expect(reset).toMatchObject({
      categoryId: groceries.id,
      categorySource: 'akahu',
      notes: 'lunch',
    });
  });

  it('bulk-updates many transactions at once', async () => {
    const travel = await cat('Travel & holidays');
    const ids = (await list('?direction=out&pending=exclude')).map((t) => t.id);
    const res = await call('POST', '/api/transactions/bulk', { ids, categoryId: travel.id });
    expect(res.json()).toEqual({ updated: ids.length });
    expect((await list(`?categoryId=${travel.id}`)).length).toBe(ids.length);

    expect(
      (await call('POST', '/api/transactions/bulk', { ids: [999999], isTransfer: true }))
        .statusCode,
    ).toBe(400);
  });

  it('returns 404 / 400 for bad ids and categories', async () => {
    expect((await call('PATCH', '/api/transactions/999999', { notes: 'x' })).statusCode).toBe(404);
    expect((await call('PATCH', '/api/transactions/abc', { notes: 'x' })).statusCode).toBe(400);
    const t = await byDesc('NETFLIX.COM');
    expect(
      (await call('PATCH', `/api/transactions/${t.id}`, { categoryId: 99999 })).statusCode,
    ).toBe(400);
    expect((await call('GET', '/api/transactions?cursor=garbage')).statusCode).toBe(400);
  });
});
