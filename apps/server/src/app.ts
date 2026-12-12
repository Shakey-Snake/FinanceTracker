import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyHelmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import type { AkahuClient } from './akahu/client';
import { registerAuth } from './auth/plugin';
import type { AppConfig } from './config';
import type { DbHandle } from './db/client';
import { webDistDir } from './paths';
import { webPushSender, type PushSender, type PushService } from './push/service';
import { registerErrorHandler } from './lib/http';
import { accountRoutes } from './routes/accounts';
import { budgetRoutes } from './routes/budgets';
import { categoryRoutes } from './routes/categories';
import { healthRoutes } from './routes/health';
import { insightRoutes } from './routes/insights';
import { pushRoutes } from './routes/push';
import { recurringRoutes } from './routes/recurring';
import { ruleRoutes } from './routes/rules';
import { syncRoutes } from './routes/sync';
import { tagRoutes } from './routes/tags';
import { transactionRoutes } from './routes/transactions';
import { startSyncScheduler } from './sync/scheduler';
import type { SyncLogger, SyncService } from './sync/sync-service';
import { Registry, registryPaths } from './users/registry';
import { Workspaces } from './users/workspaces';

declare module 'fastify' {
  interface FastifyInstance {
    config: AppConfig;
    /** Everyone who can sign in; null when sign-in is turned off (tests). */
    registry: Registry | null;
    workspaces: Workspaces;
    /** The signed-in person's database (inside a request; the only one when sign-in is off). */
    dbHandle: DbHandle;
    appVersion: string;
    /** The signed-in person's sync, or null when they haven't connected Akahu. */
    syncService: SyncService | null;
    pushService: PushService;
  }
}

export interface BuildAppOptions {
  config: AppConfig;
  /** Serve the built web app. Defaults to true in production. */
  serveWeb?: boolean;
  /** Where the built web app is (tests). */
  webDir?: string;
  logger?: boolean;
  /** Run the cron sync schedule. Defaults to true outside tests. */
  startScheduler?: boolean;
  /** Override the Akahu client (tests): used for everyone with Akahu tokens. */
  akahuClient?: AkahuClient;
  /** Require a signed-in session (and the CSRF header) on /api. Tests may turn this off. */
  requireAuth?: boolean;
  /** Override how push messages are sent (tests). */
  pushSender?: PushSender;
}

export async function buildApp({
  config,
  serveWeb = config.env === 'production',
  webDir = webDistDir,
  logger = config.env !== 'test',
  startScheduler = config.env !== 'test',
  akahuClient,
  requireAuth = true,
  pushSender = webPushSender,
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    // `tailscale serve` (or any local reverse proxy) connects from loopback; trust its
    // X-Forwarded-* headers so we know when the browser is on HTTPS.
    trustProxy: '127.0.0.1,::1',
    logger: logger
      ? {
          level: config.env === 'production' ? 'info' : 'debug',
          // Never log secrets or cookies.
          redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-akahu-id"]'],
        }
      : false,
  });

  const syncLog: SyncLogger = {
    info: (m) => app.log.info(m),
    warn: (m) => app.log.warn(m),
    error: (m) => app.log.error(m),
  };
  // With sign-in on, each person has their own database (see src/users/registry.ts).
  const registry = requireAuth
    ? new Registry(registryPaths(config.dbPath), config.sessionSecret)
    : null;
  const workspaces = new Workspaces({ config, registry, akahuClient, pushSender, log: syncLog });
  // Open (and migrate) every database at start-up, so a problem shows now, not mid-request.
  if (registry) for (const user of registry.list()) workspaces.forUser(user.id);
  else workspaces.single();

  app.decorate('config', config);
  app.decorate('registry', registry);
  app.decorate('workspaces', workspaces);
  // The signed-in person's database and services (see Workspaces.current).
  app.decorate('dbHandle', { getter: () => workspaces.current().dbHandle });
  app.decorate('syncService', { getter: () => workspaces.current().syncService() });
  app.decorate('pushService', { getter: () => workspaces.current().pushService });
  app.decorate('appVersion', process.env.npm_package_version ?? '0.1.0');

  let stopScheduler: (() => Promise<void>) | undefined;
  if (startScheduler && config.sync.cron) {
    stopScheduler = startSyncScheduler(() => workspaces.syncable(), config.sync.cron, syncLog);
  }

  app.addHook('onClose', async () => {
    await stopScheduler?.();
    workspaces.closeAll();
    registry?.close();
  });

  registerErrorHandler(app);

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Category/tag colours are applied via inline style attributes.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    // Served over plain http on localhost; HSTS only matters behind HTTPS and is set there.
    strictTransportSecurity: false,
  });

  await registerAuth(app, { requireAuth });

  await app.register(
    async (api) => {
      await api.register(healthRoutes);
      await api.register(syncRoutes);
      await api.register(accountRoutes);
      await api.register(categoryRoutes);
      await api.register(ruleRoutes);
      await api.register(transactionRoutes);
      await api.register(tagRoutes);
      await api.register(budgetRoutes);
      await api.register(recurringRoutes);
      await api.register(insightRoutes);
      await api.register(pushRoutes);
      // Unknown /api routes must 404 as JSON, never fall through to the SPA.
      api.setNotFoundHandler((req, reply) => {
        reply.code(404).send({ error: 'Not Found', path: req.url });
      });
    },
    { prefix: '/api' },
  );

  if (serveWeb) {
    if (!fs.existsSync(webDir)) {
      app.log.warn(`Web build not found at ${webDir}. Run "npm run build" first.`);
    } else {
      await app.register(fastifyStatic, {
        root: webDir,
        // Look files up when they're requested, so a rebuild while the server runs is served
        // straight away (a fixed list from start-up would miss every new file).
        wildcard: true,
        // We set Cache-Control ourselves below; the plugin's default would override it.
        cacheControl: false,
        setHeaders: (res, filePath) => {
          // Hashed build assets never change; the shell and service worker must always revalidate.
          if (/[\\/]assets[\\/]/.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      });
      // SPA fallback: any non-API GET for a page returns index.html so client routing works.
      // A missing file (an old build's script, say) is a real 404: sending the page instead
      // would make the browser try to run HTML as code, and the service worker could keep it.
      app.setNotFoundHandler((req, reply) => {
        const path = req.url.split('?')[0]!;
        const isFile = path.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(path);
        if (req.method === 'GET' && !req.url.startsWith('/api') && !isFile) {
          return reply.sendFile('index.html');
        }
        return reply.code(404).send({ error: 'Not Found' });
      });
    }
  }

  return app;
}
