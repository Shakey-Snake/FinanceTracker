import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { CSRF_HEADER, CSRF_VALUE, authStatusSchema } from '@finance/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { openDb, runMigrations } from '../db/client';
import {
  attemptLogin,
  createSession,
  FREE_ATTEMPTS,
  hashPin,
  SESSION_IDLE_MS,
  setPin,
  validateSession,
  verifyPinHash,
} from './auth';

// Test-only PIN for an in-memory database.
const TEST_PIN = '246810';
const csrf = { [CSRF_HEADER]: CSRF_VALUE };

let app: FastifyInstance;

beforeEach(async () => {
  app = await buildApp({ config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }) });
});
afterEach(async () => {
  await app.close();
});

const inject = (opts: InjectOptions) => app.inject(opts);

async function login(pin = TEST_PIN): Promise<string> {
  const res = await inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: csrf,
    payload: { pin },
  });
  expect(res.statusCode).toBe(200);
  const cookie = res.cookies.find((c) => c.name === 'ft_session')!;
  return `ft_session=${cookie.value}`;
}

describe('before a PIN is set', () => {
  it('reports pinSet=false and refuses login', async () => {
    const status = authStatusSchema.parse(
      (await inject({ method: 'GET', url: '/api/auth/status' })).json(),
    );
    expect(status).toEqual({ authenticated: false, pinSet: false, lockedUntil: null });
    const res = await inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: csrf,
      payload: { pin: TEST_PIN },
    });
    expect(res.statusCode).toBe(409);
  });
});

describe('with a PIN', () => {
  beforeEach(async () => {
    await setPin(app.dbHandle.db, TEST_PIN);
  });

  it('protects the API but leaves health and auth status public', async () => {
    expect((await inject({ method: 'GET', url: '/api/transactions' })).statusCode).toBe(401);
    expect((await inject({ method: 'GET', url: '/api/categories' })).statusCode).toBe(401);
    expect((await inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect((await inject({ method: 'GET', url: '/api/auth/status' })).json()).toMatchObject({
      authenticated: false,
      pinSet: true,
    });
  });

  it('logs in with the right PIN and sets a strict, http-only session cookie', async () => {
    const wrong = await inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: csrf,
      payload: { pin: '000000' },
    });
    expect(wrong.statusCode).toBe(401);

    const res = await inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: csrf,
      payload: { pin: TEST_PIN },
    });
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === 'ft_session')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/' });
    expect(cookie.secure).toBeFalsy(); // plain http in tests

    const headers = { cookie: `ft_session=${cookie.value}` };
    expect((await inject({ method: 'GET', url: '/api/transactions', headers })).statusCode).toBe(
      200,
    );
    expect(
      (await inject({ method: 'GET', url: '/api/auth/status', headers })).json().authenticated,
    ).toBe(true);
  });

  it('marks the cookie Secure behind an HTTPS proxy on loopback', async () => {
    const res = await inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { ...csrf, 'x-forwarded-proto': 'https' },
      payload: { pin: TEST_PIN },
    });
    expect(res.cookies.find((c) => c.name === 'ft_session')!.secure).toBe(true);
  });

  it('requires the CSRF header and a matching Origin on mutating requests', async () => {
    expect(
      (await inject({ method: 'POST', url: '/api/auth/login', payload: { pin: TEST_PIN } }))
        .statusCode,
    ).toBe(403);

    const cookie = await login();
    const tags = { method: 'POST' as const, url: '/api/tags', payload: { name: 'Holiday' } };
    expect((await inject({ ...tags, headers: { cookie } })).statusCode).toBe(403);
    expect(
      (
        await inject({
          ...tags,
          headers: { cookie, ...csrf, origin: 'https://evil.example', host: 'localhost:3000' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await inject({
          ...tags,
          headers: { cookie, ...csrf, origin: 'http://localhost:3000', host: 'localhost:3000' },
        })
      ).statusCode,
    ).toBe(201);
  });

  it('logout ends the session', async () => {
    const cookie = await login();
    await inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, ...csrf } });
    expect(
      (await inject({ method: 'GET', url: '/api/transactions', headers: { cookie } })).statusCode,
    ).toBe(401);
  });

  it('changing the PIN signs out existing sessions', async () => {
    const cookie = await login();
    await setPin(app.dbHandle.db, '13579135');
    expect(
      (await inject({ method: 'GET', url: '/api/transactions', headers: { cookie } })).statusCode,
    ).toBe(401);
  });

  it('locks out after repeated wrong PINs, even for the right PIN', async () => {
    for (let i = 0; i < FREE_ATTEMPTS - 1; i++) {
      const r = await inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: csrf,
        payload: { pin: '111111' },
      });
      expect(r.statusCode).toBe(401);
    }
    const locking = await inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: csrf,
      payload: { pin: '111111' },
    });
    expect(locking.statusCode).toBe(429);
    expect(locking.json().lockedUntil).toBeTruthy();

    const right = await inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: csrf,
      payload: { pin: TEST_PIN },
    });
    expect(right.statusCode).toBe(429);
    expect(
      (await inject({ method: 'GET', url: '/api/auth/status' })).json().lockedUntil,
    ).toBeTruthy();
  });

  it('sets security headers', async () => {
    const res = await inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
  });
});

describe('auth primitives', () => {
  it('hashes PINs with a salt and verifies them', async () => {
    const a = await hashPin(TEST_PIN);
    const b = await hashPin(TEST_PIN);
    expect(a).not.toBe(b);
    expect(a).not.toContain(TEST_PIN);
    expect(await verifyPinHash(TEST_PIN, a)).toBe(true);
    expect(await verifyPinHash('000000', a)).toBe(false);
    expect(await verifyPinHash(TEST_PIN, 'garbage')).toBe(false);
  });

  it('rejects PINs that are too short or not digits', async () => {
    const h = openDb(':memory:');
    runMigrations(h.db);
    await expect(setPin(h.db, '1234')).rejects.toThrow();
    await expect(setPin(h.db, 'abcdef')).rejects.toThrow();
    h.close();
  });

  it('lockouts grow and clear after waiting; success resets the counter', async () => {
    const h = openDb(':memory:');
    runMigrations(h.db);
    await setPin(h.db, TEST_PIN);
    const t0 = new Date('2026-12-01T00:00:00Z');
    for (let i = 0; i < FREE_ATTEMPTS; i++) await attemptLogin(h.db, '000000', t0);
    expect(await attemptLogin(h.db, TEST_PIN, new Date(t0.getTime() + 30_000))).toMatchObject({
      ok: false,
      reason: 'LOCKED',
    });
    // First lock is 1 minute.
    const t1 = new Date(t0.getTime() + 61_000);
    const next = await attemptLogin(h.db, '000000', t1);
    expect(next).toMatchObject({ ok: false, reason: 'LOCKED' });
    // Second lock is 2 minutes.
    expect(Date.parse((next as { lockedUntil: string }).lockedUntil) - t1.getTime()).toBe(120_000);
    expect(await attemptLogin(h.db, TEST_PIN, new Date(t1.getTime() + 121_000))).toEqual({
      ok: true,
    });
    // Counter reset: a single wrong attempt no longer locks.
    expect(await attemptLogin(h.db, '000000', new Date(t1.getTime() + 130_000))).toMatchObject({
      reason: 'WRONG_PIN',
    });
    h.close();
  });

  it('sessions slide on use and expire when idle', () => {
    const h = openDb(':memory:');
    runMigrations(h.db);
    const t0 = new Date('2026-12-01T00:00:00Z');
    const token = createSession(h.db, 'secret-for-tests-only-0123456789', 'vitest', t0);
    expect(validateSession(h.db, 'secret-for-tests-only-0123456789', token, t0)).toBe(true);
    expect(validateSession(h.db, 'another-secret-entirely-0123456789', token, t0)).toBe(false);
    const late = new Date(t0.getTime() + SESSION_IDLE_MS + 1000);
    expect(validateSession(h.db, 'secret-for-tests-only-0123456789', token, late)).toBe(false);
    h.close();
  });
});
