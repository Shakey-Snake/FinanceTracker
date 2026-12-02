import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accountSchema, syncLogEntrySchema, syncStatusSchema } from '@finance/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { FakeAkahu, account, txn } from '../test/fake-akahu';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const config = () => loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' });

async function appWithFake() {
  const fake = new FakeAkahu();
  fake.state.accounts = [account('acc_1')];
  fake.state.transactions = [txn('t1', 'acc_1', '2026-11-28T11:00:00.000Z', -20)];
  app = await buildApp({ requireAuth: false, config: config(), akahuClient: fake.client() });
  return fake;
}

describe('POST /api/sync', () => {
  it('returns 503 when Akahu is not configured', async () => {
    app = await buildApp({ requireAuth: false, config: config() });
    const res = await app.inject({ method: 'POST', url: '/api/sync' });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('NOT_CONFIGURED');
  });

  it('runs a sync and returns the log entry', async () => {
    await appWithFake();
    const res = await app!.inject({ method: 'POST', url: '/api/sync', payload: {} });
    expect(res.statusCode).toBe(200);
    expect(syncLogEntrySchema.parse(res.json())).toMatchObject({
      status: 'success',
      trigger: 'manual',
      added: 1,
    });

    const accounts = await app!.inject({ method: 'GET', url: '/api/accounts' });
    const [acc] = accountSchema.array().parse(accounts.json());
    expect(acc).toMatchObject({ name: 'Account acc_1', transactionCount: 1, balanceCents: 123456 });
  });

  it('returns 502 with the error entry when Akahu rejects the tokens', async () => {
    const fake = await appWithFake();
    fake.failures = [{ status: 401, body: { success: false, message: 'Unauthorized' } }];
    const res = await app!.inject({ method: 'POST', url: '/api/sync' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ status: 'error', errorCode: 'AKAHU_AUTH' });

    const status = syncStatusSchema.parse(
      (await app!.inject({ method: 'GET', url: '/api/sync/status' })).json(),
    );
    expect(status.needsReconnect).toBe(true);
  });

  it('returns 409 while a sync is already running', async () => {
    await appWithFake();
    const [a, b] = await Promise.all([
      app!.inject({ method: 'POST', url: '/api/sync' }),
      app!.inject({ method: 'POST', url: '/api/sync' }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
  });

  it('rejects an invalid body', async () => {
    await appWithFake();
    const res = await app!.inject({
      method: 'POST',
      url: '/api/sync',
      payload: { refresh: 'yes' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /api/sync/status', () => {
  it('reports configuration and schedule', async () => {
    app = await buildApp({ requireAuth: false, config: config() });
    const status = syncStatusSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/sync/status' })).json(),
    );
    expect(status).toMatchObject({
      configured: false,
      running: false,
      needsReconnect: false,
      schedule: '15 */2 * * *',
      lastSuccessAt: null,
      recent: [],
    });
  });
});

describe('config', () => {
  it('accepts SYNC_CRON=off and rejects bad expressions', () => {
    expect(loadConfig({ NODE_ENV: 'test', SYNC_CRON: 'off' }).sync.cron).toBeNull();
    expect(() => loadConfig({ NODE_ENV: 'test', SYNC_CRON: 'every hour' })).toThrow(/SYNC_CRON/);
  });
});
