import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { healthResponseSchema } from '@finance/shared';
import { buildApp } from './app';
import { loadConfig } from './config';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

const testConfig = (extra: Record<string, string> = {}) =>
  loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:', ...extra });

describe('GET /api/health', () => {
  it('returns a valid health payload', async () => {
    app = await buildApp({ requireAuth: false, config: testConfig() });
    const res = await app.inject({ method: 'GET', url: '/api/health' });

    expect(res.statusCode).toBe(200);
    const body = healthResponseSchema.parse(res.json());
    expect(body.status).toBe('ok');
    expect(body.database).toBe('ok');
    expect(body.akahuConfigured).toBe(false);
  });

  it('reports Akahu as configured when real-looking tokens are set', async () => {
    app = await buildApp({
      requireAuth: false,
      config: testConfig({ AKAHU_APP_TOKEN: 'app_tok_123', AKAHU_USER_TOKEN: 'user_tok_456' }),
    });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.json().akahuConfigured).toBe(true);
  });
});

describe('unknown routes', () => {
  it('returns JSON 404 for unknown /api paths', async () => {
    app = await buildApp({ requireAuth: false, config: testConfig() });
    const res = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'Not Found' });
  });
});

describe('serving the web app', () => {
  it('serves files added after start-up, 404s missing files and falls back for pages', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-dist-'));
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><p>shell</p>');
    try {
      app = await buildApp({
        requireAuth: false,
        serveWeb: true,
        webDir: dir,
        config: testConfig(),
      });
      // A rebuild after start-up: the new file is served straight away.
      fs.writeFileSync(path.join(dir, 'assets', 'Page-new.js'), 'export {}');
      const asset = await app.inject({ method: 'GET', url: '/assets/Page-new.js' });
      expect(asset.statusCode).toBe(200);
      expect(asset.headers['content-type']).toMatch(/javascript/);
      expect(asset.headers['cache-control']).toMatch(/immutable/);

      // An old build's file that's gone is a 404, not the page.
      expect((await app.inject({ method: 'GET', url: '/assets/Page-old.js' })).statusCode).toBe(
        404,
      );
      expect((await app.inject({ method: 'GET', url: '/missing.png' })).statusCode).toBe(404);

      const page = await app.inject({ method: 'GET', url: '/reports?x=1' });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('shell');
    } finally {
      await app?.close();
      app = undefined;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('loadConfig', () => {
  it('treats .env.example placeholders as not configured', () => {
    const cfg = testConfig({
      AKAHU_APP_TOKEN: 'app_token_xxxxxxxxxxxxxxxx',
      AKAHU_USER_TOKEN: 'user_token_xxxxxxxxxxxxxxxx',
    });
    expect(cfg.akahu).toBeNull();
  });

  it('requires a real SESSION_SECRET in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/SESSION_SECRET/);
  });

  it('defaults to binding on localhost only', () => {
    expect(testConfig().host).toBe('127.0.0.1');
  });
});
