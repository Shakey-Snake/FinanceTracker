import type { FastifyPluginAsync } from 'fastify';
import type { HealthResponse } from '@finance/shared';
import { pingDb } from '../db/client';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/health', async (): Promise<HealthResponse> => {
    const dbOk = pingDb(app.dbHandle.sqlite);
    return {
      status: dbOk ? 'ok' : 'degraded',
      version: app.appVersion,
      uptimeSeconds: Math.round(process.uptime() * 10) / 10,
      database: dbOk ? 'ok' : 'error',
      akahuConfigured: app.config.akahu !== null,
      time: new Date().toISOString(),
    };
  });
};
