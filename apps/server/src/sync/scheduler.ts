import cron, { type ScheduledTask } from 'node-cron';
import { SyncInProgressError, type SyncLogger, type SyncService } from './sync-service';

/** Runs scheduled syncs in NZ time. Returns a stop function. */
export function startSyncScheduler(
  service: SyncService,
  expression: string,
  log: SyncLogger,
): () => Promise<void> {
  const task: ScheduledTask = cron.schedule(
    expression,
    async () => {
      try {
        await service.run({ trigger: 'schedule' });
      } catch (err) {
        if (err instanceof SyncInProgressError) {
          log.info('Scheduled sync skipped: another sync is running');
        } else {
          log.error(`Scheduled sync crashed: ${(err as Error).message}`);
        }
      }
    },
    { name: 'akahu-sync', timezone: 'Pacific/Auckland', noOverlap: true },
  );
  log.info(`Scheduled Akahu sync: "${expression}" (Pacific/Auckland)`);
  return async () => {
    await task.stop();
  };
}
