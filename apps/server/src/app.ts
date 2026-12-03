import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyHelmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import { AkahuClient } from './akahu/client';
import { registerAuth } from './auth/plugin';
import type { AppConfig } from './config';
import { openDb, runMigrations, type DbHandle } from './db/client';
import { webDistDir } from './paths';
import { alertsAfterSync } from './push/alerts';
import { PushService, webPushSender, type PushSender } from './push/service';
import { seedDefaultCategories } from './categorise/seed';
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
import { SyncService, type SyncLogger } from './sync/sync-service';

declare module 'fastify' {
  interface FastifyInstance {
    config: AppConfig;
    dbHandle: DbHandle;
    appVersion: string;
    /** null when Akahu tokens aren't configured. */
    syncService: SyncService | null;
    pushService: PushService;
  }
}

export interface BuildAppOptions {
  config: AppConfig;
  /** Serve the built web app. Defaults to true in production. */
  serveWeb?: boolean;
  logger?: boolean;
  /** Run the cron sync schedule. Defaults to true outside tests. */
  startScheduler?: boolean;
  /** Override the Akahu client (tests). */
  akahuClient?: AkahuClient;
  /** Require a signed-in session (and the CSRF header) on /api. Tests may turn this off. */
  requireAuth?: boolean;
  /** Override how push messages are sent (tests). */
  pushSender?: PushSender;
}

export async function buildApp({
  config,
  serveWeb = config.env === 'production',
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

  const dbHandle = openDb(config.dbPath);
  runMigrations(dbHandle.db);
  seedDefaultCategories(dbHandle.db);

  const syncLog: SyncLogger = {
    info: (m) => app.log.info(m),
    warn: (m) => app.log.warn(m),
    error: (m) => app.log.error(m),
  };
  const client =
    akahuClient ??
    (config.akahu
      ? new AkahuClient({
          appToken: config.akahu.appToken,
          userToken: config.akahu.userToken,
          baseUrl: config.akahu.baseUrl,
        })
      : undefined);
  const pushService = new PushService(dbHandle.db, pushSender, config.vapidSubject);
  const syncService = client
    ? new SyncService({
        db: dbHandle.db,
        client,
        options: { backfillDays: config.sync.backfillDays, overlapDays: config.sync.overlapDays },
        log: syncLog,
        // After each sync: large transactions, budget thresholds, low-balance forecast.
        afterSync: async (addedIds) => {
          // With no device subscribed, don't evaluate (or mark as sent) anything.
          if (!pushService.hasSubscribers()) return;
          for (const alert of alertsAfterSync(dbHandle.db, addedIds)) {
            await pushService.sendToAll(alert);
          }
        },
      })
    : null;

  app.decorate('config', config);
  app.decorate('dbHandle', dbHandle);
  app.decorate('appVersion', process.env.npm_package_version ?? '0.1.0');
  app.decorate('syncService', syncService);
  app.decorate('pushService', pushService);

  let stopScheduler: (() => Promise<void>) | undefined;
  if (syncService && startScheduler && config.sync.cron) {
    stopScheduler = startSyncScheduler(syncService, config.sync.cron, syncLog);
  }

  app.addHook('onClose', async () => {
    await stopScheduler?.();
    dbHandle.close();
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
    if (!fs.existsSync(webDistDir)) {
      app.log.warn(`Web build not found at ${webDistDir}. Run "npm run build" first.`);
    } else {
      await app.register(fastifyStatic, {
        root: webDistDir,
        wildcard: false,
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
      // SPA fallback: any non-API GET returns index.html so client routing works.
      app.setNotFoundHandler((req, reply) => {
        if (req.method === 'GET' && !req.url.startsWith('/api')) {
          return reply.sendFile('index.html');
        }
        return reply.code(404).send({ error: 'Not Found' });
      });
    }
  }

  return app;
}
