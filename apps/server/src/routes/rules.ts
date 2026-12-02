import type { FastifyPluginAsync } from 'fastify';
import { asc, count, desc, eq, sql } from 'drizzle-orm';
import {
  applyRulesRequestSchema,
  reorderRulesSchema,
  ruleInputSchema,
  ruleUpdateSchema,
  type ApplyRulesResult,
  type Rule,
  type RulePreview,
} from '@finance/shared';
import { recategorise } from '../categorise/categoriser';
import { compileRule } from '../categorise/rules';
import type { Db } from '../db/client';
import { categories, categoryRules, transactions } from '../db/schema';
import { badRequest, notFound, parse, parseId } from '../lib/http';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

function listRules(db: Db): Rule[] {
  const counts = new Map(
    db
      .select({ ruleId: transactions.categoryRuleId, n: count() })
      .from(transactions)
      .groupBy(transactions.categoryRuleId)
      .all()
      .map((r) => [r.ruleId, r.n]),
  );
  return db
    .select()
    .from(categoryRules)
    .orderBy(asc(categoryRules.priority), asc(categoryRules.id))
    .all()
    .map((r) => ({
      id: r.id,
      priority: r.priority,
      matchField: r.matchField,
      matchType: r.matchType,
      matchValue: r.matchValue,
      amountMinCents: r.amountMinCents,
      amountMaxCents: r.amountMaxCents,
      categoryId: r.categoryId,
      isActive: r.isActive,
      matchCount: counts.get(r.id) ?? 0,
    }));
}

function assertCategory(db: Db, id: number) {
  if (!db.select({ id: categories.id }).from(categories).where(eq(categories.id, id)).get()) {
    throw badRequest('Category does not exist', 'UNKNOWN_CATEGORY');
  }
}

export const ruleRoutes: FastifyPluginAsync = async (app) => {
  const db = () => app.dbHandle.db;

  app.get('/rules', async () => listRules(db()));

  /** New rules go to the end of the list. Not applied retroactively until /rules/apply. */
  app.post('/rules', async (req, reply) => {
    const body = parse(ruleInputSchema, req.body);
    assertCategory(db(), body.categoryId);
    const last = db()
      .select({ p: categoryRules.priority })
      .from(categoryRules)
      .orderBy(desc(categoryRules.priority))
      .limit(1)
      .get();
    const row = db()
      .insert(categoryRules)
      .values({
        ...body,
        amountMinCents: body.amountMinCents ?? null,
        amountMaxCents: body.amountMaxCents ?? null,
        priority: (last?.p ?? 0) + 10,
      })
      .returning({ id: categoryRules.id })
      .get();
    return reply.code(201).send(listRules(db()).find((r) => r.id === row.id));
  });

  app.patch('/rules/:id', async (req) => {
    const id = parseId((req.params as { id: string }).id);
    const patch = parse(ruleUpdateSchema, req.body);
    const current = db().select().from(categoryRules).where(eq(categoryRules.id, id)).get();
    if (!current) throw notFound('Rule');
    // Validate the merged rule (e.g. switching an existing value to regex).
    const merged = parse(ruleInputSchema, { ...current, ...patch });
    assertCategory(db(), merged.categoryId);
    db()
      .update(categoryRules)
      .set({ ...patch, updatedAt: now })
      .where(eq(categoryRules.id, id))
      .run();
    return listRules(db()).find((r) => r.id === id);
  });

  /** Deleting a rule frees its transactions; they're re-categorised by the remaining rules. */
  app.delete('/rules/:id', async (req, reply) => {
    const id = parseId((req.params as { id: string }).id);
    db().transaction((tx) => {
      const affected = tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.categoryRuleId, id))
        .all()
        .map((r) => r.id);
      const deleted = tx.delete(categoryRules).where(eq(categoryRules.id, id)).run();
      if (deleted.changes === 0) throw notFound('Rule');
      if (affected.length > 0) recategorise(tx as unknown as Db, { ids: affected });
    });
    return reply.code(204).send();
  });

  /** Sets priorities to match the given order (all rule ids, first = highest priority). */
  app.post('/rules/reorder', async (req) => {
    const { ids } = parse(reorderRulesSchema, req.body);
    const existing = db().select({ id: categoryRules.id }).from(categoryRules).all();
    const known = new Set(existing.map((r) => r.id));
    if (
      ids.length !== known.size ||
      !ids.every((i) => known.has(i)) ||
      new Set(ids).size !== ids.length
    ) {
      throw badRequest('Reorder must list every rule exactly once');
    }
    db().transaction((tx) => {
      ids.forEach((ruleId, i) => {
        tx.update(categoryRules)
          .set({ priority: (i + 1) * 10, updatedAt: now })
          .where(eq(categoryRules.id, ruleId))
          .run();
      });
    });
    return listRules(db());
  });

  /** What an unsaved rule would match. Ignores other rules' priority on purpose. */
  app.post('/rules/preview', async (req): Promise<RulePreview> => {
    const body = parse(ruleInputSchema, req.body);
    const rule = compileRule({
      id: 0,
      priority: 0,
      matchField: body.matchField,
      matchType: body.matchType,
      matchValue: body.matchValue,
      amountMinCents: body.amountMinCents ?? null,
      amountMaxCents: body.amountMaxCents ?? null,
      categoryId: body.categoryId,
      isActive: true,
    });
    const rows = db()
      .select({
        id: transactions.id,
        postedOn: transactions.postedOn,
        description: transactions.description,
        merchant: transactions.merchant,
        amountCents: transactions.amountCents,
        categoryId: transactions.categoryId,
        categorySource: transactions.categorySource,
      })
      .from(transactions)
      .orderBy(desc(transactions.date), desc(transactions.id))
      .all();

    const result: RulePreview = { matched: 0, manual: 0, alreadyInCategory: 0, sample: [] };
    for (const r of rows) {
      if (!rule.test(r)) continue;
      result.matched++;
      if (r.categorySource === 'manual') result.manual++;
      else if (r.categoryId === body.categoryId) result.alreadyInCategory++;
      if (result.sample.length < 25) result.sample.push(r);
    }
    return result;
  });

  /** Re-run all rules over existing (non-manual) transactions. dryRun previews the diff. */
  app.post('/rules/apply', async (req): Promise<ApplyRulesResult> => {
    const { dryRun } = parse(applyRulesRequestSchema, req.body);
    const result = dryRun
      ? recategorise(db(), { dryRun: true })
      : db().transaction((tx) => recategorise(tx as unknown as Db, { dryRun: false }));
    return { dryRun, ...result };
  });
};
