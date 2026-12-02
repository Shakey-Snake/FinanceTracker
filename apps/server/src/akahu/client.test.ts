import { describe, expect, it } from 'vitest';
import { FakeAkahu, account, txn } from '../test/fake-akahu';
import { AkahuAuthError, AkahuClient, AkahuError } from './client';

describe('AkahuClient', () => {
  it('sends both auth headers', async () => {
    const fake = new FakeAkahu();
    fake.state.accounts = [account('acc_1')];
    await fake.client().getAccounts();

    const headers = fake.requests[0]!.headers;
    expect(headers.get('authorization')).toBe('Bearer user_test');
    expect(headers.get('x-akahu-id')).toBe('app_test');
  });

  it('follows cursors across pages and keeps start/end on every page', async () => {
    const fake = new FakeAkahu();
    fake.state.transactions = Array.from({ length: 5 }, (_, i) =>
      txn(`t${i}`, 'acc_1', `2026-11-0${i + 1}T11:00:00.000Z`, -10),
    );
    const items = await fake.client().getTransactions({
      start: '2026-10-01T00:00:00.000Z',
      end: '2026-12-01T00:00:00.000Z',
    });

    expect(items).toHaveLength(5);
    const pages = fake.requests.filter((r) => r.path === '/transactions');
    expect(pages).toHaveLength(3);
    for (const p of pages) {
      expect(p.query.get('start')).toBe('2026-10-01T00:00:00.000Z');
      expect(p.query.get('end')).toBe('2026-12-01T00:00:00.000Z');
    }
    expect(pages[0]!.query.has('cursor')).toBe(false);
    expect(pages[1]!.query.get('cursor')).toBe('2');
  });

  it('retries 429 and 5xx, honouring Retry-After', async () => {
    const fake = new FakeAkahu();
    fake.state.accounts = [account('acc_1')];
    fake.failures = [{ status: 429, headers: { 'Retry-After': '3' } }, { status: 503 }, 'network'];
    const sleeps: number[] = [];
    const client = new AkahuClient({
      appToken: 'a',
      userToken: 'u',
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    const accounts = await client.getAccounts();
    expect(accounts).toHaveLength(1);
    expect(fake.count('/accounts')).toBe(4);
    expect(sleeps).toEqual([3000, 1000, 2000]);
  });

  it('gives up after maxRetries with a rate-limit error', async () => {
    const fake = new FakeAkahu();
    fake.failures = Array(4).fill({ status: 429 });
    await expect(fake.client().getAccounts()).rejects.toMatchObject({
      code: 'AKAHU_RATE_LIMIT',
      status: 429,
    });
    expect(fake.count('/accounts')).toBe(4);
  });

  it('throws AkahuAuthError on 401 without retrying', async () => {
    const fake = new FakeAkahu();
    fake.failures = [{ status: 401, body: { success: false, message: 'Unauthorized' } }];
    const err = await fake
      .client()
      .getAccounts()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AkahuAuthError);
    expect((err as AkahuError).message).toContain('Unauthorized');
    expect(fake.count('/accounts')).toBe(1);
  });

  it('does not retry other 4xx errors', async () => {
    const fake = new FakeAkahu();
    fake.failures = [{ status: 400, body: { success: false, message: 'Bad start date' } }];
    await expect(fake.client().getTransactions()).rejects.toMatchObject({
      code: 'AKAHU_ERROR',
      status: 400,
    });
    expect(fake.count('/transactions')).toBe(1);
  });

  it('rejects malformed responses', async () => {
    const fake = new FakeAkahu();
    fake.state.accounts = [{ nope: true }];
    await expect(fake.client().getAccounts()).rejects.toMatchObject({ code: 'AKAHU_ERROR' });
  });

  it('never puts tokens in error messages', async () => {
    const fake = new FakeAkahu();
    fake.failures = [{ status: 403 }];
    const err = (await fake
      .client()
      .getAccounts()
      .catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain('user_test');
    expect(err.message).not.toContain('app_test');
  });
});
