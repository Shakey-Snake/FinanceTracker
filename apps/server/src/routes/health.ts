import type { FastifyPluginAsync } from 'fastify';
import type { HealthResponse } from '@finance/shared';
import { pingDb } from '../db/client';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/health', async (): Promise<HealthResponse> => {
    // Public, so no one is signed in: check the registry (or the one database without sign-in).
    const registry = app.registry;
    const dbOk = pingDb(registry ? registry.sqlite : app.dbHandle.sqlite);
    const akahuConfigured = registry
      ? registry.list().some((u) => app.workspaces.credentials(u) !== null)
      : app.config.akahu !== null;
    return {
      status: dbOk ? 'ok' : 'degraded',
      version: app.appVersion,
      uptimeSeconds: Math.round(process.uptime() * 10) / 10,
      database: dbOk ? 'ok' : 'error',
      akahuConfigured,
      time: new Date().toISOString(),
    };
  });
};
