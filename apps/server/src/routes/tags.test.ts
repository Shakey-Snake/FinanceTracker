import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tagSchema, transactionPageSchema, type Tag, type Transaction } from '@finance/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { FakeAkahu, account, pendingTxn, txn } from '../test/fake-akahu';

let app: FastifyInstance;
let fake: FakeAkahu;

beforeEach(async () => {
  fake = new FakeAkahu();
  fake.pageSize = 100;
  const recent = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
  fake.state.accounts = [account('acc_1')];
  fake.state.transactions = [
    txn('t1', 'acc_1', recent(1), -45, { description: 'AIR NZ' }),
    txn('t2', 'acc_1', recent(2), -120, { description: 'HOTEL QUEENSTOWN' }),
    txn('t3', 'acc_1', recent(3), -15, { description: 'COUNTDOWN' }),
  ];
  fake.state.pending = [pendingTxn('acc_1', recent(0), -5, 'CAFE')];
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

async function createTag(name: string, colour?: string): Promise<Tag> {
  const res = await call('POST', '/api/tags', { name, colour });
  expect(res.statusCode).toBe(201);
  return tagSchema.parse(res.json());
}

async function list(query = ''): Promise<Transaction[]> {
  return transactionPageSchema.parse((await call('GET', `/api/transactions${query}`)).json()).items;
}

async function byDesc(description: string): Promise<Transaction> {
  return (await list()).find((t) => t.description === description)!;
}

async function tags(): Promise<Tag[]> {
  return tagSchema.array().parse((await call('GET', '/api/tags')).json());
}

describe('tags CRUD', () => {
  it('creates, lists alphabetically, renames and recolours', async () => {
    await createTag('work');
    const holiday = await createTag('Holiday 2026', '#0ea5e9');
    expect((await tags()).map((t) => t.name)).toEqual(['Holiday 2026', 'work']);
    expect(holiday).toMatchObject({ colour: '#0ea5e9', transactionCount: 0 });

    const res = await call('PATCH', `/api/tags/${holiday.id}`, {
      name: 'Queenstown trip',
      colour: '#f97316',
    });
    expect(res.json()).toMatchObject({ name: 'Queenstown trip', colour: '#f97316' });
  });

  it('rejects duplicate names case-insensitively, and bad input', async () => {
    const a = await createTag('Holiday');
    expect((await call('POST', '/api/tags', { name: 'holiday' })).statusCode).toBe(409);
    const b = await createTag('Work');
    expect((await call('PATCH', `/api/tags/${b.id}`, { name: 'HOLIDAY' })).statusCode).toBe(409);
    // Renaming to a different case of its own name is fine.
    expect((await call('PATCH', `/api/tags/${a.id}`, { name: 'HOLIDAY' })).statusCode).toBe(200);
    expect((await call('POST', '/api/tags', { name: '  ' })).statusCode).toBe(400);
    expect((await call('POST', '/api/tags', { name: 'x', colour: 'red' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/tags/9999', { name: 'x' })).statusCode).toBe(404);
  });

  it('deleting a tag removes it from transactions', async () => {
    const holiday = await createTag('Holiday');
    const t1 = await byDesc('AIR NZ');
    await call('PATCH', `/api/transactions/${t1.id}`, { tagIds: [holiday.id] });
    expect((await call('DELETE', `/api/tags/${holiday.id}`)).statusCode).toBe(204);
    expect((await byDesc('AIR NZ')).tagIds).toEqual([]);
    expect((await call('DELETE', `/api/tags/${holiday.id}`)).statusCode).toBe(404);
  });
});

describe('tagging transactions', () => {
  it('replaces the tag set on a single transaction', async () => {
    const holiday = await createTag('Holiday');
    const work = await createTag('Work');
    const t1 = await byDesc('AIR NZ');

    const res = await call('PATCH', `/api/transactions/${t1.id}`, {
      tagIds: [work.id, holiday.id, holiday.id],
    });
    expect(res.json().tagIds).toEqual([holiday.id, work.id].sort((a, b) => a - b));

    await call('PATCH', `/api/transactions/${t1.id}`, { tagIds: [work.id] });
    expect((await byDesc('AIR NZ')).tagIds).toEqual([work.id]);

    // Editing other fields leaves tags alone.
    await call('PATCH', `/api/transactions/${t1.id}`, { notes: 'flight' });
    expect((await byDesc('AIR NZ')).tagIds).toEqual([work.id]);

    await call('PATCH', `/api/transactions/${t1.id}`, { tagIds: [] });
    expect((await byDesc('AIR NZ')).tagIds).toEqual([]);
  });

  it('bulk adds and removes tags without touching others', async () => {
    const holiday = await createTag('Holiday');
    const work = await createTag('Work');
    const t1 = await byDesc('AIR NZ');
    const t2 = await byDesc('HOTEL QUEENSTOWN');
    await call('PATCH', `/api/transactions/${t1.id}`, { tagIds: [work.id] });

    await call('POST', '/api/transactions/bulk', { ids: [t1.id, t2.id], addTagIds: [holiday.id] });
    expect((await byDesc('AIR NZ')).tagIds.sort()).toEqual([holiday.id, work.id].sort());
    expect((await byDesc('HOTEL QUEENSTOWN')).tagIds).toEqual([holiday.id]);
    expect((await tags()).find((t) => t.id === holiday.id)!.transactionCount).toBe(2);

    await call('POST', '/api/transactions/bulk', { ids: [t1.id, t2.id], removeTagIds: [work.id] });
    expect((await byDesc('AIR NZ')).tagIds).toEqual([holiday.id]);
  });

  it('filters the list by tag, combined with other filters', async () => {
    const holiday = await createTag('Holiday');
    const t1 = await byDesc('AIR NZ');
    const t2 = await byDesc('HOTEL QUEENSTOWN');
    await call('POST', '/api/transactions/bulk', { ids: [t1.id, t2.id], addTagIds: [holiday.id] });

    const page = transactionPageSchema.parse(
      (await call('GET', `/api/transactions?tagId=${holiday.id}`)).json(),
    );
    expect(page.items.map((t) => t.description).sort()).toEqual(['AIR NZ', 'HOTEL QUEENSTOWN']);
    expect(page).toMatchObject({ total: 2, sumCents: -16500 });
    expect((await list(`?tagId=${holiday.id}&q=hotel`)).length).toBe(1);
  });

  it('keeps tags on settled transactions across re-syncs', async () => {
    const holiday = await createTag('Holiday');
    const t1 = await byDesc('AIR NZ');
    await call('PATCH', `/api/transactions/${t1.id}`, { tagIds: [holiday.id] });
    fake.state.transactions[0] = { ...fake.state.transactions[0], merchant: { name: 'Air NZ' } };
    expect((await call('POST', '/api/sync')).json().updated).toBe(1);
    expect((await byDesc('AIR NZ')).tagIds).toEqual([holiday.id]);
  });

  it('removes tag links when Akahu deletes the transaction', async () => {
    const holiday = await createTag('Holiday');
    const t3 = await byDesc('COUNTDOWN');
    await call('PATCH', `/api/transactions/${t3.id}`, { tagIds: [holiday.id] });
    fake.state.transactions = fake.state.transactions.filter((t) => t._id !== 't3');
    expect((await call('POST', '/api/sync')).json().removed).toBe(1);
    expect((await tags())[0]!.transactionCount).toBe(0);
  });

  it('rejects unknown tag ids', async () => {
    const t1 = await byDesc('AIR NZ');
    expect((await call('PATCH', `/api/transactions/${t1.id}`, { tagIds: [999] })).statusCode).toBe(
      400,
    );
    expect(
      (await call('POST', '/api/transactions/bulk', { ids: [t1.id], addTagIds: [999] })).statusCode,
    ).toBe(400);
  });
});
