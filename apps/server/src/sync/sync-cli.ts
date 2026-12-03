// Usage: npm run sync [-- --refresh] [-- --user <name>]
// Syncs everyone with Akahu connected, or just one person.
import { loadConfig, loadDotenv } from '../config';
import { flag } from '../lib/prompt';
import { webPushSender } from '../push/service';
import { Registry, registryPaths } from '../users/registry';
import { Workspaces } from '../users/workspaces';
import { SyncInProgressError } from './sync-service';

loadDotenv();
const config = loadConfig();
const argv = process.argv.slice(2);
const only = flag(argv, '--user');
const log = { info: console.log, warn: console.warn, error: console.error };

let registry: Registry | null = new Registry(registryPaths(config.dbPath), config.sessionSecret);
// Before anyone is set up, sync DB_PATH with the .env tokens, as before people existed.
if (registry.list().length === 0) {
  registry.close();
  registry = null;
}
const workspaces = new Workspaces({ config, registry, pushSender: webPushSender, log });

let exitCode = 0;
try {
  let list = workspaces.syncable();
  if (only) {
    const user = registry?.require(only);
    list = list.filter((x) => x.name === user?.name);
    if (list.length === 0) throw new Error(`"${only}" hasn't connected Akahu.`);
  }
  if (list.length === 0) {
    throw new Error(
      'No one has Akahu connected. Set AKAHU_APP_TOKEN and AKAHU_USER_TOKEN in .env, or run: npm run users -- akahu <name>',
    );
  }
  for (const { name, service } of list) {
    const who = name ? `${name}: ` : '';
    try {
      const entry = await service.run({ trigger: 'cli', refresh: argv.includes('--refresh') });
      if (entry.status === 'success') {
        console.log(
          `${who}Done (${entry.kind}): ${entry.accounts} accounts, ${entry.added} added, ${entry.updated} updated, ${entry.removed} removed, ${entry.pending} pending.`,
        );
        if (entry.refreshRequested) {
          console.log(
            `${who}Asked Akahu to refresh from the bank; run again in a few minutes for new data.`,
          );
        }
      } else {
        console.error(`${who}Sync failed [${entry.errorCode}]: ${entry.error}`);
        exitCode = 1;
      }
    } catch (err) {
      console.error(who + (err instanceof SyncInProgressError ? err.message : String(err)));
      exitCode = 1;
    }
  }
} catch (err) {
  console.error((err as Error).message);
  exitCode = 1;
} finally {
  workspaces.closeAll();
  registry?.close();
}
// Let Node exit on its own: calling process.exit() while fetch sockets are closing
// trips a libuv assertion on Windows.
process.exitCode = exitCode;
