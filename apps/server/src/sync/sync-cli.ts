// Usage: npm run sync [-- --refresh]
import { AkahuClient } from '../akahu/client';
import { loadConfig, loadDotenv } from '../config';
import { openDb, runMigrations } from '../db/client';
import { SyncInProgressError, SyncService } from './sync-service';

loadDotenv();
const config = loadConfig();

if (!config.akahu) {
  console.error('Akahu is not configured. Set AKAHU_APP_TOKEN and AKAHU_USER_TOKEN in .env.');
  process.exit(1);
}

const handle = openDb(config.dbPath);
runMigrations(handle.db);

const service = new SyncService({
  db: handle.db,
  client: new AkahuClient(config.akahu),
  options: { backfillDays: config.sync.backfillDays, overlapDays: config.sync.overlapDays },
  log: { info: console.log, warn: console.warn, error: console.error },
});

let exitCode = 0;
try {
  const entry = await service.run({ trigger: 'cli', refresh: process.argv.includes('--refresh') });
  if (entry.status === 'success') {
    console.log(
      `Done (${entry.kind}): ${entry.accounts} accounts, ${entry.added} added, ${entry.updated} updated, ${entry.removed} removed, ${entry.pending} pending.`,
    );
    if (entry.refreshRequested) {
      console.log('Asked Akahu to refresh from the bank; run again in a few minutes for new data.');
    }
  } else {
    console.error(`Sync failed [${entry.errorCode}]: ${entry.error}`);
    exitCode = 1;
  }
} catch (err) {
  console.error(err instanceof SyncInProgressError ? err.message : err);
  exitCode = 1;
} finally {
  handle.close();
}
// Let Node exit on its own: calling process.exit() while fetch sockets are closing
// trips a libuv assertion on Windows.
process.exitCode = exitCode;
