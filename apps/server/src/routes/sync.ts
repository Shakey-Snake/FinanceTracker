import type { FastifyPluginAsync } from 'fastify';
import { syncRequestSchema, type SyncLogEntry, type SyncStatus } from '@finance/shared';
import { SyncInProgressError, readSyncStatus } from '../sync/sync-service';

export const syncRoutes: FastifyPluginAsync = async (app) => {
  app.post('/sync', async (req, reply) => {
    const service = app.syncService;
    if (!service) {
      return reply.code(503).send({
        error: 'Akahu is not configured',
        code: 'NOT_CONFIGURED',
        hint: 'Set AKAHU_APP_TOKEN and AKAHU_USER_TOKEN in .env and restart the server.',
      });
    }

    const parsed = syncRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues });
    }

    try {
      const entry: SyncLogEntry = await service.run({
        trigger: 'manual',
        refresh: parsed.data.refresh,
      });
      // Upstream failure is reported as 502 with the recorded log entry.
      return reply.code(entry.status === 'success' ? 200 : 502).send(entry);
    } catch (err) {
      if (err instanceof SyncInProgressError) {
        return reply.code(409).send({ error: err.message, code: 'SYNC_IN_PROGRESS' });
      }
      throw err;
    }
  });

  app.get('/sync/status', async (): Promise<SyncStatus> =>
    readSyncStatus(app.dbHandle.db, app.config.akahu !== null, app.config.sync.cron),
  );
};
