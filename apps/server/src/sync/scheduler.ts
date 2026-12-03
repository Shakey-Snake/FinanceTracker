import cron, { type ScheduledTask } from 'node-cron';
import { SyncInProgressError, type SyncLogger, type SyncService } from './sync-service';

/**
 * Runs scheduled syncs in NZ time: everyone with Akahu connected, one after another (asked
 * afresh on each run, so people added or connected since start-up are included). Returns a stop
 * function.
 */
export function startSyncScheduler(
  services: () => Array<{ name: string; service: SyncService }>,
  expression: string,
  log: SyncLogger,
): () => Promise<void> {
  const task: ScheduledTask = cron.schedule(
    expression,
    async () => {
      let list: Array<{ name: string; service: SyncService }>;
      try {
        list = services();
      } catch (err) {
        log.error(`Scheduled sync crashed: ${(err as Error).message}`);
        return;
      }
      for (const { name, service } of list) {
        const who = name ? ` for ${name}` : '';
        try {
          await service.run({ trigger: 'schedule' });
        } catch (err) {
          if (err instanceof SyncInProgressError) {
            log.info(`Scheduled sync${who} skipped: another sync is running`);
          } else {
            log.error(`Scheduled sync${who} crashed: ${(err as Error).message}`);
          }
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
