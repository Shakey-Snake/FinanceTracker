import type { FastifyPluginAsync } from 'fastify';
import { and, count, desc, eq, inArray, isNull, lt, or, sql, sum, type SQL } from 'drizzle-orm';
import {
  bulkUpdateTransactionsSchema,
  transactionQuerySchema,
  updateTransactionSchema,
  type Transaction,
  type TransactionPage,
  type TransactionQuery,
} from '@finance/shared';
import { recategorise } from '../categorise/categoriser';
import { setTransferManually } from '../transfers/detect';
import type { Db } from '../db/client';
import { accounts, categories, tags, transactionTags, transactions } from '../db/schema';
import { badRequest, notFound, parse, parseId } from '../lib/http';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

const columns = {
  id: transactions.id,
  date: transactions.date,
  postedOn: transactions.postedOn,
  description: transactions.description,
  merchant: transactions.merchant,
  amountCents: transactions.amountCents,
  balanceAfterCents: transactions.balanceAfterCents,
  type: transactions.type,
  isPending: transactions.isPending,
  isTransfer: transactions.isTransfer,
  transferSource: transactions.transferSource,
  transferPairId: transactions.transferPairId,
  notes: transactions.notes,
  akahuCategory: transactions.akahuCategory,
  accountId: transactions.accountId,
  accountName: accounts.name,
  categoryId: transactions.categoryId,
  categorySource: transactions.categorySource,
  categoryRuleId: transactions.categoryRuleId,
};

function encodeCursor(row: { date: string; id: number }): string {
  return Buffer.from(`${row.date}|${row.id}`).toString('base64url');
}

function decodeCursor(cursor: string): { date: string; id: number } {
  const [date, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const n = Number(id);
  if (!date || !Number.isInteger(n)) throw badRequest('Invalid cursor');
  return { date, id: n };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Adds each row's tag ids (one query for the whole page). */
function withTags<T extends { id: number }>(db: Db, rows: T[]): Array<T & { tagIds: number[] }> {
  const byTxn = new Map<number, number[]>();
  if (rows.length > 0) {
    const links = db
      .select({ transactionId: transactionTags.transactionId, tagId: transactionTags.tagId })
      .from(transactionTags)
      .where(
        inArray(
          transactionTags.transactionId,
          rows.map((r) => r.id),
        ),
      )
      .all();
    for (const l of links) {
      const list = byTxn.get(l.transactionId) ?? [];
      list.push(l.tagId);
      byTxn.set(l.transactionId, list);
    }
  }
  return rows.map((r) => ({ ...r, tagIds: (byTxn.get(r.id) ?? []).sort((a, b) => a - b) }));
}

function getTransaction(db: Db, id: number): Transaction {
  const row = db
    .select(columns)
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(eq(transactions.id, id))
    .get();
  if (!row) throw notFound('Transaction');
  return withTags(db, [row])[0]!;
}

function assertTags(db: Db, ...lists: Array<number[] | undefined>) {
  const ids = [...new Set(lists.flatMap((l) => l ?? []))];
  if (ids.length === 0) return;
  const found = db.select({ id: tags.id }).from(tags).where(inArray(tags.id, ids)).all().length;
  if (found !== ids.length) throw badRequest('Tag does not exist', 'UNKNOWN_TAG');
}

function assertCategory(db: Db, id: number | null | undefined) {
  if (id === null || id === undefined) return;
  if (!db.select({ id: categories.id }).from(categories).where(eq(categories.id, id)).get()) {
    throw badRequest('Category does not exist', 'UNKNOWN_CATEGORY');
  }
}

/**
 * Applies an edit to a set of transactions. A numeric categoryId is a manual choice;
 * null releases it back to automatic categorisation.
 */
function applyEdit(
  db: Db,
  ids: number[],
  edit: {
    categoryId?: number | null;
    notes?: string | null;
    isTransfer?: boolean;
    /** Replace the tag set. */
    tagIds?: number[];
    addTagIds?: number[];
    removeTagIds?: number[];
  },
) {
  db.transaction((tx) => {
    const set: Partial<typeof transactions.$inferInsert> = {};
    if (edit.notes !== undefined) set.notes = edit.notes?.trim() || null;
    if (edit.categoryId !== undefined) {
      Object.assign(
        set,
        edit.categoryId === null
          ? { categoryId: null, categorySource: null, categoryRuleId: null }
          : { categoryId: edit.categoryId, categorySource: 'manual', categoryRuleId: null },
      );
    }
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      if (Object.keys(set).length > 0) {
        tx.update(transactions)
          .set({ ...set, updatedAt: now })
          .where(inArray(transactions.id, chunk))
          .run();
      }
      if (edit.tagIds !== undefined) {
        tx.delete(transactionTags).where(inArray(transactionTags.transactionId, chunk)).run();
      }
      const remove = edit.removeTagIds ?? [];
      if (remove.length > 0) {
        tx.delete(transactionTags)
          .where(
            and(
              inArray(transactionTags.transactionId, chunk),
              inArray(transactionTags.tagId, remove),
            ),
          )
          .run();
      }
      const add = [...new Set([...(edit.tagIds ?? []), ...(edit.addTagIds ?? [])])];
      if (add.length > 0) {
        tx.insert(transactionTags)
          .values(chunk.flatMap((transactionId) => add.map((tagId) => ({ transactionId, tagId }))))
          .onConflictDoNothing()
          .run();
      }
    }
    if (edit.isTransfer !== undefined) {
      // Your decision; also un-pairs both sides if you say a detected pair isn't a transfer.
      setTransferManually(tx as unknown as Db, ids, edit.isTransfer);
    }
    if (edit.categoryId === null) recategorise(tx as unknown as Db, { ids });
  });
}

/** The filtered, keyset-paginated transaction list (also used by the dashboard). */
export function listTransactions(db: Db, query: TransactionQuery): TransactionPage {
  const q = parse(transactionQuerySchema, query);
  const filters: SQL[] = [];

  if (q.q) {
    const like = `%${escapeLike(q.q)}%`;
    filters.push(
      or(
        sql`${transactions.description} LIKE ${like} ESCAPE '\\'`,
        sql`${transactions.merchant} LIKE ${like} ESCAPE '\\'`,
        sql`${transactions.notes} LIKE ${like} ESCAPE '\\'`,
      )!,
    );
  }
  if (q.accountId !== undefined) filters.push(eq(transactions.accountId, q.accountId));
  if (q.categoryId === 'none') {
    filters.push(isNull(transactions.categoryId));
  } else if (q.categoryId !== undefined) {
    // A parent includes its sub-categories.
    const ids = db
      .select({ id: categories.id })
      .from(categories)
      .where(or(eq(categories.id, q.categoryId), eq(categories.parentId, q.categoryId)))
      .all()
      .map((r) => r.id);
    filters.push(inArray(transactions.categoryId, ids.length > 0 ? ids : [-1]));
  }
  if (q.from) filters.push(sql`${transactions.postedOn} >= ${q.from}`);
  if (q.to) filters.push(sql`${transactions.postedOn} <= ${q.to}`);
  if (q.direction === 'in') filters.push(sql`${transactions.amountCents} > 0`);
  if (q.direction === 'out') filters.push(sql`${transactions.amountCents} < 0`);
  if (q.minAbsCents !== undefined) {
    filters.push(sql`abs(${transactions.amountCents}) >= ${q.minAbsCents}`);
  }
  if (q.maxAbsCents !== undefined) {
    filters.push(sql`abs(${transactions.amountCents}) <= ${q.maxAbsCents}`);
  }
  if (q.pending === 'only') filters.push(eq(transactions.isPending, true));
  if (q.pending === 'exclude') filters.push(eq(transactions.isPending, false));
  if (q.tagId !== undefined) {
    filters.push(
      sql`EXISTS (SELECT 1 FROM ${transactionTags} WHERE ${transactionTags.transactionId} = ${transactions.id} AND ${transactionTags.tagId} = ${q.tagId})`,
    );
  }

  const where = filters.length > 0 ? and(...filters) : undefined;

  // Keyset pagination on (date, id) descending: stable under inserts, no OFFSET scans.
  const pageWhere = q.cursor
    ? (() => {
        const c = decodeCursor(q.cursor);
        return and(
          where,
          or(
            lt(transactions.date, c.date),
            and(eq(transactions.date, c.date), lt(transactions.id, c.id)),
          ),
        );
      })()
    : where;

  const rows = db
    .select(columns)
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(pageWhere)
    .orderBy(desc(transactions.date), desc(transactions.id))
    .limit(q.limit + 1)
    .all();

  const hasMore = rows.length > q.limit;
  const items = withTags(db, hasMore ? rows.slice(0, q.limit) : rows);

  let total: number | null = null;
  let sumCents: number | null = null;
  if (!q.cursor) {
    const agg = db
      .select({ n: count(), s: sum(transactions.amountCents) })
      .from(transactions)
      .where(where)
      .get();
    total = agg?.n ?? 0;
    sumCents = Number(agg?.s ?? 0);
  }

  return {
    items,
    nextCursor: hasMore ? encodeCursor(items[items.length - 1]!) : null,
    total,
    sumCents,
  };
}

export const transactionRoutes: FastifyPluginAsync = async (app) => {
  const db = () => app.dbHandle.db;

  app.get('/transactions', async (req): Promise<TransactionPage> =>
    listTransactions(db(), req.query as TransactionQuery),
  );

  app.get('/transactions/:id', async (req) =>
    getTransaction(db(), parseId((req.params as { id: string }).id)),
  );

  app.patch('/transactions/:id', async (req) => {
    const id = parseId((req.params as { id: string }).id);
    const edit = parse(updateTransactionSchema, req.body);
    getTransaction(db(), id);
    assertCategory(db(), edit.categoryId);
    assertTags(db(), edit.tagIds);
    applyEdit(db(), [id], edit);
    return getTransaction(db(), id);
  });

  app.post('/transactions/bulk', async (req) => {
    const { ids, ...edit } = parse(bulkUpdateTransactionsSchema, req.body);
    assertCategory(db(), edit.categoryId);
    assertTags(db(), edit.addTagIds, edit.removeTagIds);
    const unique = [...new Set(ids)];
    const found = db()
      .select({ id: transactions.id })
      .from(transactions)
      .where(inArray(transactions.id, unique))
      .all().length;
    if (found !== unique.length) throw badRequest('Some transactions do not exist');
    applyEdit(db(), unique, edit);
    return { updated: unique.length };
  });
};
