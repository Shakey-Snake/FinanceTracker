import type { FastifyPluginAsync } from 'fastify';
import { and, count, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import {
  budgetInputSchema,
  budgetSuggestionsQuerySchema,
  budgetUpdateSchema,
  monthSchema,
  totalBudgetSchema,
  type BudgetMonth,
  type BudgetSuggestions,
  type Dashboard,
} from '@finance/shared';
import { z } from 'zod';
import { computeBudgetMonth, currentMonth, TOTAL_BUDGET_KEY } from '../budgets/budget-calc';
import type { Db } from '../db/client';
import { budgetAmounts, budgets, categories, settings, transactions } from '../db/schema';
import { setSetting } from '../db/settings';
import { badRequest, conflict, notFound, parse, parseId } from '../lib/http';
import { suggestBudgets } from '../budgets/suggestions';
import { listTransactions } from './transactions';

const monthQuery = z.object({ month: monthSchema.optional() });
const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

function assertExpenseCategory(db: Db, id: number) {
  const c = db
    .select({ type: categories.type })
    .from(categories)
    .where(eq(categories.id, id))
    .get();
  if (!c) throw badRequest('Category does not exist', 'UNKNOWN_CATEGORY');
  if (c.type !== 'expense') {
    throw badRequest('Budgets can only be set on expense categories', 'NOT_EXPENSE');
  }
}

function budgetFor(db: Db, id: number, month: string) {
  return computeBudgetMonth(db, month).budgets.find((b) => b.id === id) ?? null;
}

export const budgetRoutes: FastifyPluginAsync = async (app) => {
  const db = () => app.dbHandle.db;

  app.get('/budgets', async (req): Promise<BudgetMonth> => {
    const { month } = parse(monthQuery, req.query);
    return computeBudgetMonth(db(), month ?? currentMonth());
  });

  app.post('/budgets', async (req, reply) => {
    const body = parse(budgetInputSchema, req.body);
    assertExpenseCategory(db(), body.categoryId);
    if (
      db()
        .select({ id: budgets.id })
        .from(budgets)
        .where(eq(budgets.categoryId, body.categoryId))
        .get()
    ) {
      throw conflict('That category already has a budget', 'DUPLICATE_BUDGET');
    }
    const startMonth = body.startMonth ?? currentMonth();
    const row = db().transaction((tx) => {
      const created = tx
        .insert(budgets)
        .values({
          categoryId: body.categoryId,
          amountCents: body.amountCents,
          rollover: body.rollover ?? false,
          startMonth,
        })
        .returning({ id: budgets.id })
        .get();
      tx.insert(budgetAmounts)
        .values({ budgetId: created.id, fromMonth: startMonth, amountCents: body.amountCents })
        .run();
      return created;
    });
    return reply
      .code(201)
      .send(budgetFor(db(), row.id, currentMonth() < startMonth ? startMonth : currentMonth()));
  });

  app.patch('/budgets/:id', async (req) => {
    const id = parseId((req.params as { id: string }).id);
    const { fromMonth: requestedFrom, ...body } = parse(budgetUpdateSchema, req.body);
    const current = db().select().from(budgets).where(eq(budgets.id, id)).get();
    if (!current) throw notFound('Budget');
    // A new amount applies from the given month (default: this month) onwards; earlier months
    // keep what they had, so past results and rollover carried in don't change.
    const fromMonth = [requestedFrom ?? currentMonth(), current.startMonth].sort().at(-1)!;

    db().transaction((tx) => {
      if (body.amountCents !== undefined) {
        tx.delete(budgetAmounts)
          .where(and(eq(budgetAmounts.budgetId, id), gte(budgetAmounts.fromMonth, fromMonth)))
          .run();
        tx.insert(budgetAmounts)
          .values({ budgetId: id, fromMonth, amountCents: body.amountCents })
          .run();
      }
      tx.update(budgets)
        .set({ ...body, updatedAt: now })
        .where(eq(budgets.id, id))
        .run();
    });
    return budgetFor(db(), id, currentMonth() < fromMonth ? fromMonth : currentMonth());
  });

  /** Overall monthly spending limit across everything (null removes it). */
  /** Monthly amounts suggested from your recent spending (nothing is saved). */
  app.get('/budgets/suggestions', async (req): Promise<BudgetSuggestions> => {
    const { months } = parse(budgetSuggestionsQuerySchema, req.query);
    return suggestBudgets(db(), months);
  });

  app.put('/budgets/total', async (req) => {
    const { amountCents } = parse(totalBudgetSchema, req.body);
    if (amountCents === null) db().delete(settings).where(eq(settings.key, TOTAL_BUDGET_KEY)).run();
    else setSetting(db(), TOTAL_BUDGET_KEY, String(amountCents));
    return { amountCents };
  });

  app.delete('/budgets/:id', async (req, reply) => {
    const id = parseId((req.params as { id: string }).id);
    if (db().delete(budgets).where(eq(budgets.id, id)).run().changes === 0)
      throw notFound('Budget');
    return reply.code(204).send();
  });

  /** Everything the home screen needs in one round trip. */
  app.get('/dashboard', async (req): Promise<Dashboard> => {
    const { month: m } = parse(monthQuery, req.query);
    const month = m ?? currentMonth();
    const inMonth = and(
      gte(transactions.postedOn, `${month}-01`),
      lte(transactions.postedOn, `${month}-31`),
      eq(transactions.isTransfer, false),
      sql`coalesce(${categories.type}, 'expense') <> 'transfer'`,
    );
    const totals = db()
      .select({
        income: sql<number>`coalesce(sum(case when ${transactions.amountCents} > 0 then ${transactions.amountCents} end), 0)`,
        spending: sql<number>`coalesce(-sum(case when ${transactions.amountCents} < 0 then ${transactions.amountCents} end), 0)`,
      })
      .from(transactions)
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(inMonth)
      .get();
    const uncategorised =
      db()
        .select({ n: count() })
        .from(transactions)
        .leftJoin(categories, eq(categories.id, transactions.categoryId))
        .where(and(inMonth, isNull(transactions.categoryId)))
        .get()?.n ?? 0;

    return {
      month,
      incomeCents: Number(totals?.income ?? 0),
      spendingCents: Number(totals?.spending ?? 0),
      budgets: computeBudgetMonth(db(), month),
      recent: listTransactions(db(), { limit: 5 }).items,
      uncategorisedCount: uncategorised,
    };
  });
};
