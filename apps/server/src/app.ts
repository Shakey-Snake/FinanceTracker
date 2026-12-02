import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { AppConfig } from './config';
import { openDb, runMigrations, type DbHandle } from './db/client';
import { webDistDir } from './paths';
import { healthRoutes } from './routes/health';

declare module 'fastify' {
  interface FastifyInstance {
    config: AppConfig;
    dbHandle: DbHandle;
    appVersion: string;
  }
}

export interface BuildAppOptions {
  config: AppConfig;
  /** Serve the built web app. Defaults to true in production. */
  serveWeb?: boolean;
  logger?: boolean;
}

export async function buildApp({
  config,
  serveWeb = config.env === 'production',
  logger = config.env !== 'test',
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

  app.decorate('config', config);
  app.decorate('dbHandle', dbHandle);
  app.decorate('appVersion', process.env.npm_package_version ?? '0.1.0');
  app.addHook('onClose', async () => dbHandle.close());

  await app.register(
    async (api) => {
      await api.register(healthRoutes);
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
