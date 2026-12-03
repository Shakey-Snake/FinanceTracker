import { createHash } from 'node:crypto';
import { and, desc, eq, gt, inArray, lt } from 'drizzle-orm';
import type { SyncErrorCode, SyncLogEntry, SyncStatus, SyncTrigger } from '@finance/shared';
import { AkahuError, type AkahuClient } from '../akahu/client';
import type { AkahuAccount, AkahuPendingTransaction, AkahuTransaction } from '../akahu/types';
import type { Db } from '../db/client';
import { accounts, balanceSnapshots, syncLog, transactions } from '../db/schema';
import { getSetting, setSetting } from '../db/settings';
import { recategorise } from '../categorise/categoriser';
import { cleanUpOrphanedPairs, detectTransfers } from '../transfers/detect';
import { DAY_MS, nzDate, toIso } from '../lib/dates';
import { toCents, toCentsOrNull } from '../lib/money';

export interface SyncOptions {
  /** How far back the first sync reaches. Personal Akahu apps allow 730 days. */
  backfillDays: number;
  /** Incremental syncs re-fetch this many days before the last successful sync. */
  overlapDays: number;
  /** Akahu ignores manual refreshes within its rest period (15 min by default). */
  refreshCooldownMs: number;
  /** A `running` sync older than this is treated as crashed and released. */
  staleLockMs: number;
}

export const defaultSyncOptions: SyncOptions = {
  backfillDays: 730,
  overlapDays: 14,
  refreshCooldownMs: 15 * 60 * 1000,
  staleLockMs: 30 * 60 * 1000,
};

export interface SyncLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface SyncServiceDeps {
  db: Db;
  client: AkahuClient;
  options?: Partial<SyncOptions>;
  now?: () => Date;
  log?: SyncLogger;
  /** Runs after a successful sync with the ids of newly added settled transactions. */
  afterSync?: (addedIds: number[]) => Promise<void> | void;
}

export interface RunSyncParams {
  trigger: SyncTrigger;
  refresh?: boolean;
}

export class SyncInProgressError extends Error {
  constructor() {
    super('A sync is already running');
    this.name = 'SyncInProgressError';
  }
}

const LAST_REFRESH_KEY = 'akahu.last_refresh_requested_at';
const silentLogger: SyncLogger = { info() {}, warn() {}, error() {} };

interface Counts {
  accounts: number;
  added: number;
  updated: number;
  removed: number;
  pending: number;
}

export class SyncService {
  private readonly db: Db;
  private readonly client: AkahuClient;
  private readonly opts: SyncOptions;
  private readonly now: () => Date;
  private readonly log: SyncLogger;
  private readonly afterSync?: (addedIds: number[]) => Promise<void> | void;

  constructor(deps: SyncServiceDeps) {
    this.db = deps.db;
    this.client = deps.client;
    this.opts = { ...defaultSyncOptions, ...deps.options };
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? silentLogger;
    this.afterSync = deps.afterSync;
  }

  /**
   * Runs one sync. Throws SyncInProgressError if another sync (in this or another process)
   * holds the lock. Akahu/network failures do not throw: they are recorded and returned as
   * a log entry with status "error".
   */
  async run({ trigger, refresh = false }: RunSyncParams): Promise<SyncLogEntry> {
    const startedAt = this.now();
    const logId = this.acquireLock(trigger, startedAt);

    try {
      const refreshRequested = refresh ? await this.maybeRefresh(startedAt) : false;

      const lastSuccess = this.lastSuccess();
      const kind = lastSuccess ? 'incremental' : 'backfill';
      const windowStartMs = lastSuccess
        ? Date.parse(lastSuccess.startedAt) - this.opts.overlapDays * DAY_MS
        : startedAt.getTime() - this.opts.backfillDays * DAY_MS;
      const windowStart = new Date(windowStartMs).toISOString();
      const windowEnd = startedAt.toISOString();

      // All network I/O first, so a failure part-way never leaves partial writes.
      const akahuAccounts = await this.client.getAccounts();
      const settled = await this.client.getTransactions({ start: windowStart, end: windowEnd });
      const pending = await this.client.getPendingTransactions();

      const addedIds: number[] = [];
      const counts = this.db.transaction((tx) =>
        this.applyChanges(
          tx as unknown as Db,
          {
            akahuAccounts,
            settled,
            pending,
            windowStart,
            syncedAt: startedAt,
          },
          addedIds,
        ),
      );

      this.db
        .update(syncLog)
        .set({
          status: 'success',
          finishedAt: this.now().toISOString(),
          kind,
          windowStart,
          refreshRequested,
          ...counts,
        })
        .where(eq(syncLog.id, logId))
        .run();

      this.log.info(
        `Sync ${logId} (${kind}) ok: ${counts.accounts} accounts, +${counts.added} ~${counts.updated} -${counts.removed}, ${counts.pending} pending`,
      );
      // Notifications etc. must never turn a good sync into a failed one.
      try {
        await this.afterSync?.(addedIds);
      } catch (err) {
        this.log.warn(`After-sync step failed: ${(err as Error).message}`);
      }
    } catch (err) {
      const { code, message } = classifyError(err);
      this.db
        .update(syncLog)
        .set({
          status: 'error',
          finishedAt: this.now().toISOString(),
          errorCode: code,
          error: message,
        })
        .where(eq(syncLog.id, logId))
        .run();
      this.log.error(`Sync ${logId} failed [${code}]: ${message}`);
    }

    return this.getEntry(logId);
  }

  // --- internals -------------------------------------------------------------

  private acquireLock(trigger: SyncTrigger, startedAt: Date): number {
    // better-sqlite3 transactions are synchronous; drizzle's "immediate" behaviour takes the
    // write lock up front, so two processes cannot both pass the "is anything running?" check.
    return this.db.transaction(
      (tx) => {
        tx.update(syncLog)
          .set({
            status: 'error',
            finishedAt: startedAt.toISOString(),
            errorCode: 'INTERNAL',
            error: 'Sync was interrupted (process stopped or crashed)',
          })
          .where(
            and(eq(syncLog.status, 'running'), lt(syncLog.startedAt, this.staleCutoff(startedAt))),
          )
          .run();

        const running = tx
          .select({ id: syncLog.id })
          .from(syncLog)
          .where(eq(syncLog.status, 'running'))
          .get();
        if (running) throw new SyncInProgressError();

        const row = tx
          .insert(syncLog)
          .values({ startedAt: startedAt.toISOString(), status: 'running', trigger })
          .returning({ id: syncLog.id })
          .get();
        return row.id;
      },
      { behavior: 'immediate' },
    );
  }

  private staleCutoff(at: Date): string {
    return new Date(at.getTime() - this.opts.staleLockMs).toISOString();
  }

  private async maybeRefresh(now: Date): Promise<boolean> {
    const last = getSetting(this.db, LAST_REFRESH_KEY);
    if (last && now.getTime() - Date.parse(last) < this.opts.refreshCooldownMs) {
      this.log.info('Skipping Akahu refresh: still within cooldown');
      return false;
    }
    await this.client.refresh();
    setSetting(this.db, LAST_REFRESH_KEY, now.toISOString());
    return true;
  }

  private lastSuccess() {
    return this.db
      .select({ startedAt: syncLog.startedAt })
      .from(syncLog)
      .where(eq(syncLog.status, 'success'))
      .orderBy(desc(syncLog.id))
      .limit(1)
      .get();
  }

  private applyChanges(
    db: Db,
    input: {
      akahuAccounts: AkahuAccount[];
      settled: AkahuTransaction[];
      pending: AkahuPendingTransaction[];
      windowStart: string;
      syncedAt: Date;
    },
    /** Collects ids of newly added settled transactions. */
    addedIds: number[] = [],
  ): Counts {
    const syncedAtIso = input.syncedAt.toISOString();
    const counts: Counts = {
      accounts: input.akahuAccounts.length,
      added: 0,
      updated: 0,
      removed: 0,
      pending: 0,
    };

    // 1. Accounts + daily balance snapshot
    const accountIds = new Map<string, number>();
    const today = nzDate(input.syncedAt);
    for (const a of input.akahuAccounts) {
      const values = {
        name: a.name,
        institution: a.connection.name,
        type: a.type,
        formattedAccount: a.formatted_account ?? null,
        status: a.status,
        currency: a.balance?.currency ?? 'NZD',
        balanceCents: toCentsOrNull(a.balance?.current),
        availableCents: toCentsOrNull(a.balance?.available),
        akahuRefreshedAt: a.refreshed?.transactions ?? null,
        lastSyncedAt: syncedAtIso,
        rawJson: JSON.stringify(a),
        updatedAt: syncedAtIso,
      };
      const row = db
        .insert(accounts)
        .values({ akahuId: a._id, ...values })
        .onConflictDoUpdate({ target: accounts.akahuId, set: values })
        .returning({ id: accounts.id })
        .get();
      accountIds.set(a._id, row.id);

      if (values.balanceCents !== null) {
        db.insert(balanceSnapshots)
          .values({ accountId: row.id, snapshotOn: today, balanceCents: values.balanceCents })
          .onConflictDoUpdate({
            target: [balanceSnapshots.accountId, balanceSnapshots.snapshotOn],
            set: { balanceCents: values.balanceCents, updatedAt: syncedAtIso },
          })
          .run();
      }
    }
    const syncedAccountIds = [...accountIds.values()];
    if (syncedAccountIds.length === 0) return counts;

    // 2. Settled transactions: upsert by Akahu _id. User-owned fields (notes, is_transfer,
    //    category) are never touched here; categorisation runs in step 5.
    const touched: number[] = [];
    const seen = new Set<string>();
    for (const t of input.settled) {
      const accountId = accountIds.get(t._account);
      if (accountId === undefined) continue;
      seen.add(t._id);

      const date = toIso(t.date);
      const rawJson = JSON.stringify(t);
      const values = {
        accountId,
        date,
        postedOn: nzDate(new Date(date)),
        description: t.description,
        amountCents: toCents(t.amount),
        balanceAfterCents: toCentsOrNull(t.balance),
        type: t.type ?? null,
        merchant: t.merchant?.name ?? null,
        akahuCategory: t.category?.name ?? null,
        akahuCategoryGroup: t.category?.groups?.personal_finance?.name ?? null,
        isPending: false,
        akahuUpdatedAt: t.updated_at ?? null,
        rawJson,
      };

      const existing = db
        .select({ id: transactions.id, rawJson: transactions.rawJson })
        .from(transactions)
        .where(eq(transactions.akahuId, t._id))
        .get();

      if (!existing) {
        const inserted = db
          .insert(transactions)
          .values({ akahuId: t._id, ...values })
          .returning({ id: transactions.id })
          .get();
        touched.push(inserted.id);
        addedIds.push(inserted.id);
        counts.added++;
      } else if (existing.rawJson !== rawJson) {
        db.update(transactions)
          .set({ ...values, updatedAt: syncedAtIso })
          .where(eq(transactions.id, existing.id))
          .run();
        touched.push(existing.id);
        counts.updated++;
      }
    }

    // 3. Removals: Akahu sometimes replaces a bank-modified transaction with a new _id.
    //    Anything settled we hold inside the fetched window that Akahu no longer returned
    //    has been deleted upstream.
    const local = db
      .select({ id: transactions.id, akahuId: transactions.akahuId })
      .from(transactions)
      .where(
        and(
          eq(transactions.isPending, false),
          gt(transactions.date, input.windowStart),
          inArray(transactions.accountId, syncedAccountIds),
        ),
      )
      .all();
    const stale = local.filter((r) => !seen.has(r.akahuId));
    if (stale.length > 0 && seen.size === 0) {
      // Guard: an empty response while we hold data for this window is more likely an
      // upstream glitch than every transaction being deleted. Don't wipe anything.
      this.log.warn(
        `Akahu returned no transactions but ${stale.length} exist locally in the window; skipping removals`,
      );
    } else {
      for (const r of stale) {
        db.delete(transactions).where(eq(transactions.id, r.id)).run();
        counts.removed++;
      }
    }

    // 4. Pending: no stable ids upstream, so replace the whole set every sync (Akahu's advice).
    db.delete(transactions)
      .where(
        and(eq(transactions.isPending, true), inArray(transactions.accountId, syncedAccountIds)),
      )
      .run();
    const occurrences = new Map<string, number>();
    for (const p of input.pending) {
      const accountId = accountIds.get(p._account);
      if (accountId === undefined) continue;
      const date = toIso(p.date);
      const base = `${p._account}|${date}|${p.amount}|${p.description}`;
      const n = occurrences.get(base) ?? 0;
      occurrences.set(base, n + 1);
      const akahuId = `pending:${createHash('sha256').update(`${base}|${n}`).digest('hex').slice(0, 32)}`;

      const insertedPending = db
        .insert(transactions)
        .values({
          akahuId,
          accountId,
          date,
          postedOn: nzDate(new Date(date)),
          description: p.description,
          amountCents: toCents(p.amount),
          type: p.type ?? null,
          isPending: true,
          akahuUpdatedAt: p.updated_at ?? null,
          rawJson: JSON.stringify(p),
        })
        .returning({ id: transactions.id })
        .get();
      touched.push(insertedPending.id);
      counts.pending++;
    }

    // 5. Auto-categorise new/changed rows (rules, then Akahu mapping). Manual choices are kept.
    if (touched.length > 0) recategorise(db, { ids: touched });

    // 6. Transfers between your own accounts: pair new rows, and un-pair any auto pair
    //    that lost a side to an upstream deletion.
    if (counts.removed > 0) cleanUpOrphanedPairs(db);
    if (touched.length > 0) detectTransfers(db, { ids: touched });

    return counts;
  }

  private getEntry(id: number): SyncLogEntry {
    const row = this.db.select().from(syncLog).where(eq(syncLog.id, id)).get();
    if (!row) throw new Error(`sync_log row ${id} missing`);
    return toEntry(row);
  }
}

/** Status without needing an Akahu client (used when tokens aren't configured). */
export function readSyncStatus(
  db: Db,
  configured: boolean,
  schedule: string | null,
  now = new Date(),
  limit = 10,
): SyncStatus {
  const recent = db
    .select()
    .from(syncLog)
    .orderBy(desc(syncLog.id))
    .limit(limit)
    .all()
    .map(toEntry);
  const staleCutoff = new Date(now.getTime() - defaultSyncOptions.staleLockMs).toISOString();
  return buildStatus(db, recent, configured, schedule, staleCutoff);
}

function buildStatus(
  db: Db,
  recent: SyncLogEntry[],
  configured: boolean,
  schedule: string | null,
  staleCutoff: string,
): SyncStatus {
  const running = recent.some((r) => r.status === 'running' && r.startedAt >= staleCutoff);
  const lastFinished = recent.find((r) => r.status !== 'running');
  const lastSuccess = db
    .select({ finishedAt: syncLog.finishedAt })
    .from(syncLog)
    .where(eq(syncLog.status, 'success'))
    .orderBy(desc(syncLog.id))
    .limit(1)
    .get();
  return {
    configured,
    running,
    needsReconnect: lastFinished?.errorCode === 'AKAHU_AUTH',
    schedule,
    lastSuccessAt: lastSuccess?.finishedAt ?? null,
    recent,
  };
}

function toEntry(row: typeof syncLog.$inferSelect): SyncLogEntry {
  return {
    id: row.id,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    status: row.status,
    trigger: row.trigger,
    kind: row.kind,
    accounts: row.accounts,
    added: row.added,
    updated: row.updated,
    removed: row.removed,
    pending: row.pending,
    refreshRequested: row.refreshRequested,
    errorCode: (row.errorCode as SyncErrorCode | null) ?? null,
    error: row.error,
  };
}

function classifyError(err: unknown): { code: SyncErrorCode; message: string } {
  if (err instanceof AkahuError) return { code: err.code, message: err.message };
  return { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) };
}
