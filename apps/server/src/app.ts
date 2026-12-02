import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { AkahuClient } from './akahu/client';
import type { AppConfig } from './config';
import { openDb, runMigrations, type DbHandle } from './db/client';
import { webDistDir } from './paths';
import { seedDefaultCategories } from './categorise/seed';
import { registerErrorHandler } from './lib/http';
import { accountRoutes } from './routes/accounts';
import { categoryRoutes } from './routes/categories';
import { healthRoutes } from './routes/health';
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
}

export async function buildApp({
  config,
  serveWeb = config.env === 'production',
  logger = config.env !== 'test',
  startScheduler = config.env !== 'test',
  akahuClient,
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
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
  const syncService = client
    ? new SyncService({
        db: dbHandle.db,
        client,
        options: { backfillDays: config.sync.backfillDays, overlapDays: config.sync.overlapDays },
        log: syncLog,
      })
    : null;

  app.decorate('config', config);
  app.decorate('dbHandle', dbHandle);
  app.decorate('appVersion', process.env.npm_package_version ?? '0.1.0');
  app.decorate('syncService', syncService);

  let stopScheduler: (() => Promise<void>) | undefined;
  if (syncService && startScheduler && config.sync.cron) {
    stopScheduler = startSyncScheduler(syncService, config.sync.cron, syncLog);
  }

  app.addHook('onClose', async () => {
    await stopScheduler?.();
    dbHandle.close();
  });

  registerErrorHandler(app);

  await app.register(
    async (api) => {
      await api.register(healthRoutes);
      await api.register(syncRoutes);
      await api.register(accountRoutes);
      await api.register(categoryRoutes);
      await api.register(ruleRoutes);
      await api.register(transactionRoutes);
      await api.register(tagRoutes);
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
      await app.register(fastifyStatic, { root: webDistDir, wildcard: false });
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
