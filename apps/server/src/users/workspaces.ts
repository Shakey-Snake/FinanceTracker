import { AsyncLocalStorage } from 'node:async_hooks';
import { eq } from 'drizzle-orm';
import { AkahuClient } from '../akahu/client';
import { seedDefaultCategories } from '../categorise/seed';
import type { AppConfig } from '../config';
import { openDb, runMigrations, type DbHandle } from '../db/client';
import { pushSubscriptions } from '../db/schema';
import { alertsAfterSync } from '../push/alerts';
import { PushService, type PushSender } from '../push/service';
import { SyncService, type SyncLogger } from '../sync/sync-service';
import type { Registry, User } from './registry';

/** One person's data and the services that work on it. */
export interface Workspace {
  /** null when sign-in is turned off (tests): then there's one workspace, at DB_PATH. */
  userId: number | null;
  dbHandle: DbHandle;
  pushService: PushService;
  /** Built from the current Akahu tokens on each call, so token changes apply at once. */
  syncService(): SyncService | null;
}

export interface AkahuCredentials {
  appToken: string;
  userToken: string;
  baseUrl: string;
}

export interface WorkspacesDeps {
  config: AppConfig;
  /** null when sign-in is turned off. */
  registry: Registry | null;
  /** Tests: used in place of a real client wherever there are credentials. */
  akahuClient?: AkahuClient;
  pushSender: PushSender;
  log: SyncLogger;
}

const SINGLE = 'single';

/**
 * Opens each person's database on first use and keeps it open. Requests run inside the signed-in
 * person's workspace (see `run`), which is what `app.dbHandle`, `app.syncService` and
 * `app.pushService` return, so route code never chooses a database itself.
 */
export class Workspaces {
  private readonly cache = new Map<number | typeof SINGLE, Workspace>();
  private readonly als = new AsyncLocalStorage<Workspace>();
  private singleClient: AkahuClient | null | undefined;

  constructor(private readonly deps: WorkspacesDeps) {}

  /** Runs `fn` (and everything it awaits) as the given workspace. */
  run(workspace: Workspace, fn: () => void): void {
    this.als.run(workspace, fn);
  }

  /** The workspace of the request being handled. */
  current(): Workspace {
    const ws = this.als.getStore();
    if (ws) return ws;
    if (!this.deps.registry) return this.single();
    throw new Error('No signed-in person for this request');
  }

  /** With sign-in turned off: the one database at DB_PATH, with the .env (or test) client. */
  single(): Workspace {
    if (this.deps.registry) throw new Error('Sign-in is on: use forUser()');
    let ws = this.cache.get(SINGLE);
    if (!ws) {
      ws = this.open(null, this.deps.config.dbPath, '', () => {
        this.singleClient ??=
          this.deps.akahuClient ??
          (this.deps.config.akahu ? new AkahuClient(this.deps.config.akahu) : null);
        return this.singleClient;
      });
      this.cache.set(SINGLE, ws);
    }
    return ws;
  }

  forUser(userId: number): Workspace {
    const registry = this.requireRegistry();
    let ws = this.cache.get(userId);
    if (!ws) {
      const user = registry.get(userId);
      if (!user) throw new Error(`No person with id ${userId}`);
      ws = this.open(userId, registry.paths.resolve(user.dbFile), user.name, () => {
        const current = registry.get(userId);
        const creds = current && this.credentials(current);
        return creds ? this.clientFor(creds.creds) : null;
      });
      this.cache.set(userId, ws);
    }
    return ws;
  }

  /**
   * A person's Akahu tokens: the ones they saved in the app, else (for the first person only,
   * whose data is DB_PATH) the ones in .env. Nobody else ever falls back to .env, so a new person
   * can't sync someone else's bank.
   */
  credentials(user: User): { creds: AkahuCredentials; source: 'env' | 'saved' } | null {
    const baseUrl = this.deps.config.akahuBaseUrl;
    if (user.akahuAppToken && user.akahuUserToken) {
      return {
        creds: { appToken: user.akahuAppToken, userToken: user.akahuUserToken, baseUrl },
        source: 'saved',
      };
    }
    const env = this.deps.config.akahu;
    if (env && this.deps.registry?.isPrimary(user)) return { creds: env, source: 'env' };
    return null;
  }

  clientFor(creds: AkahuCredentials): AkahuClient {
    return this.deps.akahuClient ?? new AkahuClient(creds);
  }

  /** Everyone with Akahu connected, for scheduled and command-line syncs. */
  syncable(): Array<{ name: string; service: SyncService }> {
    if (!this.deps.registry) {
      const service = this.single().syncService();
      return service ? [{ name: '', service }] : [];
    }
    const out: Array<{ name: string; service: SyncService }> = [];
    for (const user of this.deps.registry.list()) {
      if (!this.credentials(user)) continue;
      const service = this.forUser(user.id).syncService();
      if (service) out.push({ name: user.name, service });
    }
    return out;
  }

  /**
   * A device now belongs to `userId` (they signed in on it): stop sending everyone else's
   * notifications to it, so one person's alerts never show on another's lock screen.
   */
  forgetDeviceForOthers(userId: number, endpoint: string): void {
    if (!this.deps.registry) return;
    for (const user of this.deps.registry.list()) {
      if (user.id === userId) continue;
      this.forUser(user.id)
        .dbHandle.db.delete(pushSubscriptions)
        .where(eq(pushSubscriptions.endpoint, endpoint))
        .run();
    }
  }

  closeAll(): void {
    for (const ws of this.cache.values()) ws.dbHandle.close();
    this.cache.clear();
  }

  private requireRegistry(): Registry {
    if (!this.deps.registry) throw new Error('Sign-in is off: use single()');
    return this.deps.registry;
  }

  private open(
    userId: number | null,
    dbPath: string,
    name: string,
    client: () => AkahuClient | null,
  ): Workspace {
    const { config, pushSender, log } = this.deps;
    const dbHandle = openDb(dbPath);
    runMigrations(dbHandle.db);
    seedDefaultCategories(dbHandle.db);
    const pushService = new PushService(dbHandle.db, pushSender, config.vapidSubject);
    const prefix = name ? `[${name}] ` : '';
    const syncLog: SyncLogger = {
      info: (m) => log.info(prefix + m),
      warn: (m) => log.warn(prefix + m),
      error: (m) => log.error(prefix + m),
    };
    return {
      userId,
      dbHandle,
      pushService,
      syncService: () => {
        const c = client();
        if (!c) return null;
        return new SyncService({
          db: dbHandle.db,
          client: c,
          options: {
            backfillDays: config.sync.backfillDays,
            overlapDays: config.sync.overlapDays,
          },
          log: syncLog,
          // After each sync: large transactions, budget thresholds, low-balance forecast.
          afterSync: async (addedIds) => {
            // With no device subscribed, don't evaluate (or mark as sent) anything.
            if (!pushService.hasSubscribers()) return;
            for (const alert of alertsAfterSync(dbHandle.db, addedIds)) {
              await pushService.sendToAll(alert);
            }
          },
        });
      },
    };
  }
}
