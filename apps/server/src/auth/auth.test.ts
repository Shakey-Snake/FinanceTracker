import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { accountInfoSchema, authStatusSchema, CSRF_HEADER, CSRF_VALUE } from '@finance/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { openDb, runMigrations } from '../db/client';
import { getSetting, setSetting } from '../db/settings';
import { FakeAkahu, account, txn } from '../test/fake-akahu';
import { Registry, registryPaths } from '../users/registry';
import { FREE_ATTEMPTS, hashPin, SESSION_IDLE_MS, sessionId, verifyPinHash } from './auth';

// Test-only PINs for in-memory databases.
const TEST_PIN = '246810';
const SAM_PIN = '135791';
const SECRET = 'secret-for-tests-only-0123456789';
const csrf = { [CSRF_HEADER]: CSRF_VALUE };

let app: FastifyInstance;

async function start(env: Record<string, string> = {}, akahuClient?: FakeAkahu) {
  app = await buildApp({
    config: loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:', ...env }),
    akahuClient: akahuClient?.client(),
  });
}
afterEach(async () => {
  await app?.close();
});

const inject = (opts: InjectOptions) => app.inject(opts);
const status = async (cookie?: string) =>
  authStatusSchema.parse(
    (
      await inject({ method: 'GET', url: '/api/auth/status', headers: cookie ? { cookie } : {} })
    ).json(),
  );
const loginAs = (pin: string, name?: string) =>
  inject({ method: 'POST', url: '/api/auth/login', headers: csrf, payload: { name, pin } });

async function login(pin = TEST_PIN, name?: string): Promise<string> {
  const res = await loginAs(pin, name);
  expect(res.statusCode).toBe(200);
  const cookie = res.cookies.find((c) => c.name === 'ft_session')!;
  return `ft_session=${cookie.value}`;
}

describe('before anyone is set up', () => {
  beforeEach(() => start());

  it('reports pinSet=false and refuses login', async () => {
    expect(await status()).toEqual({
      authenticated: false,
      pinSet: false,
      lockedUntil: null,
      users: [],
      user: null,
    });
    expect((await loginAs(TEST_PIN)).statusCode).toBe(409);
  });
});

describe('with one person', () => {
  beforeEach(async () => {
    await start();
    await app.registry!.add('Me', TEST_PIN);
  });

  it('protects the API but leaves health and auth status public', async () => {
    expect((await inject({ method: 'GET', url: '/api/transactions' })).statusCode).toBe(401);
    expect((await inject({ method: 'GET', url: '/api/categories' })).statusCode).toBe(401);
    expect((await inject({ method: 'GET', url: '/api/account' })).statusCode).toBe(401);
    expect((await inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect(await status()).toMatchObject({ authenticated: false, pinSet: true, users: ['Me'] });
  });

  it('logs in with just the PIN and sets a strict, http-only session cookie', async () => {
    expect((await loginAs('000000')).statusCode).toBe(401);

    const res = await loginAs(TEST_PIN);
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === 'ft_session')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/' });
    expect(cookie.secure).toBeFalsy(); // plain http in tests

    const headers = { cookie: `ft_session=${cookie.value}` };
    expect((await inject({ method: 'GET', url: '/api/transactions', headers })).statusCode).toBe(
      200,
    );
    expect(await status(headers.cookie)).toMatchObject({
      authenticated: true,
      user: { name: 'Me' },
    });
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
    await app.registry!.setPin(app.registry!.findByName('Me')!.id, '13579135');
    expect(
      (await inject({ method: 'GET', url: '/api/transactions', headers: { cookie } })).statusCode,
    ).toBe(401);
  });

  it('locks out after repeated wrong PINs, even for the right PIN', async () => {
    for (let i = 0; i < FREE_ATTEMPTS - 1; i++) {
      expect((await loginAs('111111')).statusCode).toBe(401);
    }
    const locking = await loginAs('111111');
    expect(locking.statusCode).toBe(429);
    expect(locking.json().lockedUntil).toBeTruthy();
    expect((await loginAs(TEST_PIN)).statusCode).toBe(429);
    expect((await status()).lockedUntil).toBeTruthy();
  });

  it('sets security headers', async () => {
    const res = await inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
  });
});

describe('with two people', () => {
  const fake = () => {
    const f = new FakeAkahu();
    f.pageSize = 100;
    f.state.accounts = [account('acc_1')];
    f.state.transactions = [txn('t1', 'acc_1', '2026-11-20T00:00:00.000Z', -42)];
    return f;
  };

  // Me (the first person) uses the tokens in .env; Sam has none.
  const ENV_TOKENS = { AKAHU_APP_TOKEN: 'app_token_from_env', AKAHU_USER_TOKEN: 'user_from_env' };

  let f: FakeAkahu;
  beforeEach(async () => {
    f = fake();
    await start(ENV_TOKENS, f);
    await app.registry!.add('Me', TEST_PIN);
    await app.registry!.add('Sam', SAM_PIN);
  });

  const call = (
    cookie: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ) => inject({ method, url, headers: { cookie, ...csrf }, payload: payload as never });

  it('asks who you are, and signs each person in to their own name', async () => {
    expect(await status()).toMatchObject({ users: ['Me', 'Sam'], lockedUntil: null });
    const noName = await loginAs(SAM_PIN);
    expect(noName.statusCode).toBe(400);
    expect(noName.json().code).toBe('NAME_REQUIRED');
    // Someone else's PIN doesn't work, and an unknown name looks like a wrong PIN.
    expect((await loginAs(TEST_PIN, 'Sam')).statusCode).toBe(401);
    expect((await loginAs(SAM_PIN, 'Nobody')).statusCode).toBe(401);
    // Names aren't case sensitive.
    const sam = await login(SAM_PIN, 'sam');
    expect((await status(sam)).user).toEqual({ name: 'Sam' });
  });

  it('keeps each person’s data completely separate', async () => {
    const me = await login(TEST_PIN, 'Me');
    const sam = await login(SAM_PIN, 'Sam');

    expect((await call(me, 'POST', '/api/tags', { name: 'Holiday' })).statusCode).toBe(201);
    expect((await call(me, 'POST', '/api/sync')).statusCode).toBe(200);

    const tagNames = async (c: string) =>
      (await call(c, 'GET', '/api/tags')).json().map((t: { name: string }) => t.name);
    expect(await tagNames(me)).toEqual(['Holiday']);
    expect(await tagNames(sam)).toEqual([]);
    expect((await call(me, 'GET', '/api/accounts')).json()).toHaveLength(1);
    expect((await call(sam, 'GET', '/api/accounts')).json()).toEqual([]);
    // Each has their own categories (seeded separately), so edits don't leak either.
    const cats = (await call(sam, 'GET', '/api/categories')).json();
    expect(cats.length).toBeGreaterThan(5);
  });

  it('only the first person falls back to the .env tokens; others connect their own', async () => {
    const me = await login(TEST_PIN, 'Me');
    const sam = await login(SAM_PIN, 'Sam');
    const info = async (c: string) =>
      accountInfoSchema.parse((await call(c, 'GET', '/api/account')).json());

    expect(await info(me)).toEqual({ name: 'Me', akahu: { connected: true, source: 'env' } });
    expect(await info(sam)).toEqual({ name: 'Sam', akahu: { connected: false, source: null } });
    expect((await call(sam, 'POST', '/api/sync')).statusCode).toBe(503);
    expect((await call(sam, 'GET', '/api/sync/status')).json().configured).toBe(false);
    expect(app.workspaces.syncable().map((s) => s.name)).toEqual(['Me']);

    // Akahu turns down the tokens: nothing is saved.
    f.failures.push({ status: 401, body: { success: false, message: 'Unauthorized' } });
    const tokens = { appToken: 'app_token_for_sam', userToken: 'user_token_for_sam' };
    const rejected = await call(sam, 'PUT', '/api/account/akahu', tokens);
    expect(rejected.statusCode).toBe(400);
    expect((await info(sam)).akahu.connected).toBe(false);

    const saved = await call(sam, 'PUT', '/api/account/akahu', tokens);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ name: 'Sam', akahu: { connected: true, source: 'saved' } });
    expect(JSON.stringify(saved.json())).not.toContain('token_for_sam');
    expect(app.workspaces.syncable().map((s) => s.name)).toEqual(['Me', 'Sam']);
    expect((await call(sam, 'POST', '/api/sync')).statusCode).toBe(200);
    expect((await call(sam, 'GET', '/api/accounts')).json()).toHaveLength(1);

    expect((await call(sam, 'DELETE', '/api/account/akahu')).json().akahu.connected).toBe(false);
  });

  it('locks out each person separately', async () => {
    for (let i = 0; i < FREE_ATTEMPTS; i++) await loginAs('000000', 'Sam');
    expect((await loginAs(SAM_PIN, 'Sam')).statusCode).toBe(429);
    expect((await loginAs(TEST_PIN, 'Me')).statusCode).toBe(200);
  });

  it('a device signed in to by someone new stops getting the previous person’s alerts', async () => {
    const me = await login(TEST_PIN, 'Me');
    const sam = await login(SAM_PIN, 'Sam');
    const device = {
      endpoint: 'https://push.example.com/send/shared-phone',
      keys: { p256dh: 'BPublicKeyForTests', auth: 'authSecret' },
    };
    const devices = async (c: string) => (await call(c, 'GET', '/api/push')).json().devices;

    await call(me, 'POST', '/api/push/subscribe', device);
    expect(await devices(me)).toBe(1);
    // Sam signs in on the same phone: the app claims it for Sam.
    const claimed = await call(sam, 'POST', '/api/push/claim', { endpoint: device.endpoint });
    expect(claimed.json()).toEqual({ devices: 0, mine: false });
    expect(await devices(me)).toBe(0);

    // Subscribing does the same.
    await call(me, 'POST', '/api/push/subscribe', device);
    await call(sam, 'POST', '/api/push/subscribe', device);
    expect(await devices(me)).toBe(0);
    expect(await devices(sam)).toBe(1);
  });

  it('a removed person is signed out everywhere', async () => {
    const sam = await login(SAM_PIN, 'Sam');
    app.registry!.remove(app.registry!.findByName('Sam')!.id);
    expect((await call(sam, 'GET', '/api/tags')).statusCode).toBe(401);
    expect((await status()).users).toEqual(['Me']);
  });
});

describe('the registry', () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(registryPaths(':memory:'), SECRET);
  });
  afterEach(() => registry.close());

  it('hashes PINs with a salt and verifies them', async () => {
    const a = await hashPin(TEST_PIN);
    const b = await hashPin(TEST_PIN);
    expect(a).not.toBe(b);
    expect(a).not.toContain(TEST_PIN);
    expect(await verifyPinHash(TEST_PIN, a)).toBe(true);
    expect(await verifyPinHash('000000', a)).toBe(false);
    expect(await verifyPinHash(TEST_PIN, 'garbage')).toBe(false);
  });

  it('validates PINs and names, and keeps names unique', async () => {
    await expect(registry.add('Me', '1234')).rejects.toThrow();
    await expect(registry.add('Me', 'abcdef')).rejects.toThrow();
    await expect(registry.add('', TEST_PIN)).rejects.toThrow('Name is required');
    await expect(registry.add('<script>', TEST_PIN)).rejects.toThrow();
    await registry.add('Me', TEST_PIN);
    await expect(registry.add('me', TEST_PIN)).rejects.toThrow('already exists');
  });

  it('gives the first person DB_PATH and everyone else a new file', async () => {
    const paths = registryPaths(path.join('data', 'finance.db'));
    expect(paths.registry).toBe(path.join('data', 'finance-users.db'));
    expect(paths.primaryFile).toBe('finance.db');
    expect(paths.fileFor(2)).toBe('finance-user-2.db');

    const me = await registry.add('Me', TEST_PIN);
    const sam = await registry.add('Sam', SAM_PIN);
    expect(registry.isPrimary(me)).toBe(true);
    expect(registry.isPrimary(sam)).toBe(false);
    expect(sam.dbFile).toBe(`memory-user-${sam.id}`);
  });

  it('lockouts grow and clear after waiting; success resets the counter', async () => {
    await registry.add('Me', TEST_PIN);
    const t0 = new Date('2026-12-01T00:00:00Z');
    for (let i = 0; i < FREE_ATTEMPTS; i++) await registry.attemptLogin('Me', '000000', t0);
    expect(
      await registry.attemptLogin('Me', TEST_PIN, new Date(t0.getTime() + 30_000)),
    ).toMatchObject({ ok: false, reason: 'LOCKED' });
    // First lock is 1 minute.
    const t1 = new Date(t0.getTime() + 61_000);
    const next = await registry.attemptLogin('Me', '000000', t1);
    expect(next).toMatchObject({ ok: false, reason: 'LOCKED' });
    // Second lock is 2 minutes.
    expect(Date.parse((next as { lockedUntil: string }).lockedUntil) - t1.getTime()).toBe(120_000);
    expect(
      await registry.attemptLogin('Me', TEST_PIN, new Date(t1.getTime() + 121_000)),
    ).toMatchObject({ ok: true });
    // Counter reset: a single wrong attempt no longer locks.
    expect(
      await registry.attemptLogin('Me', '000000', new Date(t1.getTime() + 130_000)),
    ).toMatchObject({ reason: 'WRONG_PIN' });
  });

  it('sessions slide on use and expire when idle', async () => {
    const me = await registry.add('Me', TEST_PIN);
    const t0 = new Date('2026-12-01T00:00:00Z');
    const token = registry.createSession(me.id, 'vitest', t0);
    expect(registry.validateSession(token, t0)).toBe(me.id);
    const other = new Registry(registryPaths(':memory:'), 'another-secret-entirely-0123456789');
    expect(other.validateSession(token, t0)).toBeNull();
    other.close();
    const late = new Date(t0.getTime() + SESSION_IDLE_MS + 1000);
    expect(registry.validateSession(token, late)).toBeNull();
  });
});

describe('upgrading from a single PIN', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-upgrade-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('makes the existing PIN, data and sessions the first person’s', async () => {
    const dbPath = path.join(dir, 'finance.db');
    // A database as the single-PIN version left it: a PIN, a signed-in phone, and some data.
    const old = openDb(dbPath);
    runMigrations(old.db);
    // …before migration 0007, which moved sign-in out of this file.
    old.sqlite.exec(
      'DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)',
    );
    old.sqlite.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL, user_agent TEXT)`);
    setSetting(old.db, 'auth.pin_hash', await hashPin(TEST_PIN));
    const token = 'token-from-the-phone';
    const now = new Date();
    old.sqlite
      .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)')
      .run(
        sessionId(SECRET, token),
        now.toISOString(),
        now.toISOString(),
        new Date(now.getTime() + SESSION_IDLE_MS).toISOString(),
        'Pixel',
      );
    old.sqlite.exec("INSERT INTO tags (name) VALUES ('Holiday')");
    old.close();

    app = await buildApp({
      config: loadConfig({ NODE_ENV: 'test', DB_PATH: dbPath, SESSION_SECRET: SECRET }),
    });
    expect(app.registry!.list().map((u) => u.name)).toEqual(['Me']);
    const cookie = `ft_session=${token}`;
    // Still signed in, and still sees the same data.
    expect(await status(cookie)).toMatchObject({ authenticated: true, user: { name: 'Me' } });
    const tags = (await inject({ method: 'GET', url: '/api/tags', headers: { cookie } })).json();
    expect(tags.map((t: { name: string }) => t.name)).toEqual(['Holiday']);
    // The same PIN works.
    expect((await loginAs(TEST_PIN)).statusCode).toBe(200);
    await app.close();

    // The old copy of the PIN is gone from the data file.
    const after = openDb(dbPath);
    expect(getSetting(after.db, 'auth.pin_hash')).toBeUndefined();
    expect(
      after.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sessions'").get(),
    ).toBeUndefined();
    after.close();
    expect(fs.existsSync(path.join(dir, 'finance-users.db'))).toBe(true);
  });
});
