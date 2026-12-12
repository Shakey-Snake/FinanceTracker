import type { FastifyPluginAsync } from 'fastify';
import { and, count, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import {
  budgetInputSchema,
  budgetPlanInputSchema,
  budgetPlanMonthSchema,
  budgetPlanUpdateSchema,
  budgetSuggestionsQuerySchema,
  budgetUpdateSchema,
  monthSchema,
  totalBudgetSchema,
  type BudgetMonth,
  type BudgetPlan,
  type BudgetSuggestions,
  type Dashboard,
} from '@finance/shared';
import { z } from 'zod';
import {
  computeBudgetMonth,
  currentMonth,
  listPlans,
  planResolver,
  TOTAL_BUDGET_KEY,
} from '../budgets/budget-calc';
import type { Db } from '../db/client';
import {
  budgetAmounts,
  budgetPlanMonths,
  budgetPlans,
  budgets,
  categories,
  settings,
  transactions,
} from '../db/schema';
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

/** A budget's status in `month`, worked out within its own plan. */
function budgetFor(db: Db, id: number, month: string) {
  const row = db.select({ planId: budgets.planId }).from(budgets).where(eq(budgets.id, id)).get();
  if (!row) return null;
  return (
    computeBudgetMonth(db, month, new Date(), { planId: row.planId }).budgets.find(
      (b) => b.id === id,
    ) ?? null
  );
}

function planOrThrow(db: Db, id: number) {
  const plan = db.select().from(budgetPlans).where(eq(budgetPlans.id, id)).get();
  if (!plan) throw notFound('Budget plan');
  return plan;
}

function assertPlanNameFree(db: Db, name: string, exceptId?: number) {
  const clash = db
    .select({ id: budgetPlans.id })
    .from(budgetPlans)
    .where(sql`lower(${budgetPlans.name}) = lower(${name})`)
    .get();
  if (clash && clash.id !== exceptId) {
    throw conflict('There is already a plan with that name', 'DUPLICATE_PLAN');
  }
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
    const startMonth = body.startMonth ?? currentMonth();
    const planId = body.planId ?? planResolver(db()).planFor(startMonth);
    planOrThrow(db(), planId);
    if (
      db()
        .select({ id: budgets.id })
        .from(budgets)
        .where(and(eq(budgets.categoryId, body.categoryId), eq(budgets.planId, planId)))
        .get()
    ) {
      throw conflict('That category already has a budget in this plan', 'DUPLICATE_BUDGET');
    }
    const row = db().transaction((tx) => {
      const created = tx
        .insert(budgets)
        .values({
          planId,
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
    // keep what they had, so past results and rollover carried in don't change. (Months before
    // the earliest amount use that earliest amount.)
    const fromMonth = requestedFrom ?? currentMonth();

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

  // --- Plans: named sets of budgets, one per month ----------------------------------------

  app.get('/budgets/plans', async (): Promise<BudgetPlan[]> => listPlans(db()));

  app.post('/budgets/plans', async (req, reply) => {
    const { name, copyFromPlanId } = parse(budgetPlanInputSchema, req.body);
    assertPlanNameFree(db(), name);
    if (copyFromPlanId !== undefined) planOrThrow(db(), copyFromPlanId);
    const id = db().transaction((tx) => {
      const plan = tx.insert(budgetPlans).values({ name }).returning({ id: budgetPlans.id }).get();
      if (copyFromPlanId !== undefined) {
        const source = tx.select().from(budgets).where(eq(budgets.planId, copyFromPlanId)).all();
        for (const b of source) {
          const copy = tx
            .insert(budgets)
            .values({
              planId: plan.id,
              categoryId: b.categoryId,
              period: b.period,
              amountCents: b.amountCents,
              rollover: b.rollover,
              startMonth: b.startMonth,
            })
            .returning({ id: budgets.id })
            .get();
          const history = tx
            .select()
            .from(budgetAmounts)
            .where(eq(budgetAmounts.budgetId, b.id))
            .all();
          for (const h of history) {
            tx.insert(budgetAmounts)
              .values({ budgetId: copy.id, fromMonth: h.fromMonth, amountCents: h.amountCents })
              .run();
          }
        }
      }
      return plan.id;
    });
    return reply.code(201).send(listPlans(db()).find((p) => p.id === id));
  });

  app.patch('/budgets/plans/:id', async (req) => {
    const id = parseId((req.params as { id: string }).id);
    const body = parse(budgetPlanUpdateSchema, req.body);
    planOrThrow(db(), id);
    if (body.name !== undefined) assertPlanNameFree(db(), body.name, id);
    db().transaction((tx) => {
      if (body.name !== undefined) {
        tx.update(budgetPlans).set({ name: body.name }).where(eq(budgetPlans.id, id)).run();
      }
      if (body.isDefault) {
        tx.update(budgetPlans).set({ isDefault: false }).run();
        tx.update(budgetPlans).set({ isDefault: true }).where(eq(budgetPlans.id, id)).run();
        // Months that picked this plan now just use the default.
        tx.delete(budgetPlanMonths).where(eq(budgetPlanMonths.planId, id)).run();
      }
    });
    return listPlans(db()).find((p) => p.id === id);
  });

  app.delete('/budgets/plans/:id', async (req, reply) => {
    const id = parseId((req.params as { id: string }).id);
    const plan = planOrThrow(db(), id);
    if (plan.isDefault) {
      throw badRequest('Make another plan the default before deleting this one', 'DEFAULT_PLAN');
    }
    db().transaction((tx) => {
      // Months that used it go back to the default; its budgets (and their history) go too.
      tx.delete(budgetPlanMonths).where(eq(budgetPlanMonths.planId, id)).run();
      const ids = tx
        .select({ id: budgets.id })
        .from(budgets)
        .where(eq(budgets.planId, id))
        .all()
        .map((r) => r.id);
      if (ids.length) tx.delete(budgets).where(inArray(budgets.id, ids)).run();
      tx.delete(budgetPlans).where(eq(budgetPlans.id, id)).run();
    });
    return reply.code(204).send();
  });

  /** Choose which plan a month uses (null or the default plan = use the default). */
  app.put('/budgets/plan-month', async (req): Promise<BudgetMonth> => {
    const { month, planId } = parse(budgetPlanMonthSchema, req.body);
    const plan = planId === null ? null : planOrThrow(db(), planId);
    if (!plan || plan.isDefault) {
      db().delete(budgetPlanMonths).where(eq(budgetPlanMonths.month, month)).run();
    } else {
      db()
        .insert(budgetPlanMonths)
        .values({ month, planId: plan.id })
        .onConflictDoUpdate({ target: budgetPlanMonths.month, set: { planId: plan.id } })
        .run();
    }
    return computeBudgetMonth(db(), month);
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
