import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { TransferDetectResult } from '@finance/shared';
import type { Db } from '../db/client';
import { accounts, transactions } from '../db/schema';

/** Opposite amounts in two of your accounts within this many days are treated as a transfer. */
export const TRANSFER_WINDOW_DAYS = 3;

interface Candidate {
  id: number;
  accountId: number;
  accountName: string;
  postedOn: string;
  amountCents: number;
  description: string;
}

function dayNumber(isoDate: string): number {
  return Math.round(Date.parse(`${isoDate}T00:00:00Z`) / 86_400_000);
}

/**
 * Finds money moving between your own accounts: a settled debit in one account and a settled
 * credit of exactly the same amount in another, a few days apart. Matched pairs are marked as
 * transfers so they don't count as spending or income.
 *
 * Never touches a transaction whose transfer status you set yourself (transfer_source='manual'),
 * or one that's already paired. When `ids` is given, only pairs involving those transactions
 * are considered (used after a sync).
 */
export function detectTransfers(
  db: Db,
  opts: { ids?: number[]; dryRun?: boolean } = {},
): TransferDetectResult {
  const rows: Candidate[] = db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountName: accounts.name,
      postedOn: transactions.postedOn,
      amountCents: transactions.amountCents,
      description: transactions.description,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        eq(transactions.isPending, false),
        eq(transactions.isTransfer, false),
        isNull(transactions.transferSource),
        isNull(transactions.transferPairId),
      ),
    )
    .all();

  const focus = opts.ids ? new Set(opts.ids) : null;
  const credits = new Map<number, Candidate[]>(); // keyed by amount
  for (const r of rows) {
    if (r.amountCents <= 0) continue;
    const list = credits.get(r.amountCents) ?? [];
    list.push(r);
    credits.set(r.amountCents, list);
  }
  const used = new Set<number>();
  const pairs: TransferDetectResult['pairs'] = [];

  const debits = rows
    .filter((r) => r.amountCents < 0)
    .sort((a, b) => a.postedOn.localeCompare(b.postedOn) || a.id - b.id);
  for (const out of debits) {
    const options = (credits.get(-out.amountCents) ?? []).filter(
      (c) =>
        !used.has(c.id) &&
        c.accountId !== out.accountId &&
        Math.abs(dayNumber(c.postedOn) - dayNumber(out.postedOn)) <= TRANSFER_WINDOW_DAYS &&
        (!focus || focus.has(out.id) || focus.has(c.id)),
    );
    if (options.length === 0) continue;
    // Closest in time wins; ties go to the earliest id for determinism.
    const best = options.sort(
      (a, b) =>
        Math.abs(dayNumber(a.postedOn) - dayNumber(out.postedOn)) -
          Math.abs(dayNumber(b.postedOn) - dayNumber(out.postedOn)) || a.id - b.id,
    )[0]!;
    used.add(best.id);
    pairs.push({
      outId: out.id,
      inId: best.id,
      amountCents: -out.amountCents,
      outDate: out.postedOn,
      inDate: best.postedOn,
      outAccount: out.accountName,
      inAccount: best.accountName,
      description: out.description,
    });
  }

  if (!opts.dryRun) {
    for (const p of pairs) {
      db.update(transactions)
        .set({ isTransfer: true, transferSource: 'auto', transferPairId: p.inId })
        .where(eq(transactions.id, p.outId))
        .run();
      db.update(transactions)
        .set({ isTransfer: true, transferSource: 'auto', transferPairId: p.outId })
        .where(eq(transactions.id, p.inId))
        .run();
    }
  }
  return { dryRun: !!opts.dryRun, pairs };
}

/**
 * After transactions are deleted upstream, an auto pair can lose one side. Un-pair the
 * survivor so it's treated normally again (manual decisions are left alone).
 */
export function cleanUpOrphanedPairs(db: Db): number {
  const ids = db
    .select({ id: transactions.id })
    .from(transactions)
    .all()
    .map((r) => r.id);
  const orphaned = db
    .update(transactions)
    .set({ isTransfer: false, transferSource: null, transferPairId: null })
    .where(
      and(
        eq(transactions.transferSource, 'auto'),
        sql`${transactions.transferPairId} IS NOT NULL`,
        ids.length > 0 ? notInArray(transactions.transferPairId, ids) : undefined,
      ),
    )
    .run();
  return orphaned.changes;
}

/**
 * You decided whether these are transfers. Records the decision so detection leaves them be;
 * un-marking one side of a pair un-pairs (and un-marks) the other side too.
 */
export function setTransferManually(db: Db, ids: number[], isTransfer: boolean): void {
  if (ids.length === 0) return;
  const partners = db
    .select({ pair: transactions.transferPairId })
    .from(transactions)
    .where(and(inArray(transactions.id, ids), sql`${transactions.transferPairId} IS NOT NULL`))
    .all()
    .map((r) => r.pair!)
    .filter((id) => !ids.includes(id));

  if (!isTransfer) {
    const all = [...ids, ...partners];
    db.update(transactions)
      .set({ isTransfer: false, transferSource: 'manual', transferPairId: null })
      .where(inArray(transactions.id, all))
      .run();
    return;
  }
  // Marking as a transfer keeps an existing pairing; it just becomes your decision.
  db.update(transactions)
    .set({ isTransfer: true, transferSource: 'manual' })
    .where(inArray(transactions.id, ids))
    .run();
}
