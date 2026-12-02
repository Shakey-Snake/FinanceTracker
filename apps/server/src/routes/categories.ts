import type { FastifyPluginAsync } from 'fastify';
import { and, asc, count, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  createCategorySchema,
  mergeCategorySchema,
  updateCategorySchema,
  type Category,
} from '@finance/shared';
import { recategorise } from '../categorise/categoriser';
import type { Db } from '../db/client';
import { categories, categoryRules, transactions } from '../db/schema';
import { badRequest, conflict, notFound, parse, parseId } from '../lib/http';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export function listCategories(db: Db): Category[] {
  const txCounts = db
    .select({ categoryId: transactions.categoryId, n: count() })
    .from(transactions)
    .groupBy(transactions.categoryId)
    .all();
  const ruleCounts = db
    .select({ categoryId: categoryRules.categoryId, n: count() })
    .from(categoryRules)
    .groupBy(categoryRules.categoryId)
    .all();
  const txMap = new Map(txCounts.map((r) => [r.categoryId, r.n]));
  const ruleMap = new Map(ruleCounts.map((r) => [r.categoryId, r.n]));

  return db
    .select()
    .from(categories)
    .orderBy(asc(categories.sortOrder), asc(categories.name))
    .all()
    .map((c) => ({
      id: c.id,
      name: c.name,
      parentId: c.parentId,
      type: c.type,
      colour: c.colour,
      icon: c.icon,
      systemKey: c.systemKey,
      sortOrder: c.sortOrder,
      transactionCount: txMap.get(c.id) ?? 0,
      ruleCount: ruleMap.get(c.id) ?? 0,
    }));
}

function getCategory(db: Db, id: number) {
  const row = db.select().from(categories).where(eq(categories.id, id)).get();
  if (!row) throw notFound('Category');
  return row;
}

function assertValidParent(db: Db, parentId: number | null | undefined, selfId?: number) {
  if (parentId === null || parentId === undefined) return;
  if (parentId === selfId) throw badRequest('A category cannot be its own parent');
  const parent = getCategory(db, parentId);
  if (parent.parentId !== null) {
    throw badRequest('Sub-categories can only sit under a top-level category');
  }
  if (selfId !== undefined) {
    const hasChildren = db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.parentId, selfId))
      .get();
    if (hasChildren)
      throw badRequest('A category with sub-categories cannot become a sub-category');
  }
}

function assertUniqueName(db: Db, name: string, parentId: number | null, selfId?: number) {
  const clash = db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        sql`lower(${categories.name}) = lower(${name})`,
        parentId === null ? sql`${categories.parentId} IS NULL` : eq(categories.parentId, parentId),
        selfId !== undefined ? ne(categories.id, selfId) : undefined,
      ),
    )
    .get();
  if (clash) throw conflict(`A category called "${name}" already exists here`, 'DUPLICATE_NAME');
}

export const categoryRoutes: FastifyPluginAsync = async (app) => {
  const db = () => app.dbHandle.db;

  app.get('/categories', async () => listCategories(db()));

  app.post('/categories', async (req, reply) => {
    const body = parse(createCategorySchema, req.body);
    const parentId = body.parentId ?? null;
    assertValidParent(db(), parentId);
    assertUniqueName(db(), body.name, parentId);
    const parent = parentId !== null ? getCategory(db(), parentId) : null;

    const maxOrder =
      db()
        .select({ m: sql<number>`coalesce(max(${categories.sortOrder}), 0)` })
        .from(categories)
        .get()?.m ?? 0;

    const row = db()
      .insert(categories)
      .values({
        name: body.name,
        parentId,
        // Sub-categories inherit type (and default colour) from their parent.
        type: parent?.type ?? body.type,
        colour: body.colour ?? parent?.colour ?? '#64748b',
        icon: body.icon ?? null,
        sortOrder: maxOrder + 1,
      })
      .returning({ id: categories.id })
      .get();
    return reply.code(201).send(listCategories(db()).find((c) => c.id === row.id));
  });

  app.patch('/categories/:id', async (req) => {
    const id = parseId((req.params as { id: string }).id);
    const body = parse(updateCategorySchema, req.body);
    const current = getCategory(db(), id);

    const parentId = body.parentId === undefined ? current.parentId : body.parentId;
    if (body.parentId !== undefined) assertValidParent(db(), parentId, id);
    if (body.name !== undefined || body.parentId !== undefined) {
      assertUniqueName(db(), body.name ?? current.name, parentId, id);
    }
    const parent = parentId !== null ? getCategory(db(), parentId) : null;
    const type = parent?.type ?? body.type ?? current.type;

    db().transaction((tx) => {
      tx.update(categories)
        .set({
          name: body.name,
          parentId,
          type,
          colour: body.colour,
          icon: body.icon,
          updatedAt: now,
        })
        .where(eq(categories.id, id))
        .run();
      // Keep children consistent with a top-level type change.
      if (parent === null && type !== current.type) {
        tx.update(categories).set({ type }).where(eq(categories.parentId, id)).run();
      }
    });
    return listCategories(db()).find((c) => c.id === id);
  });

  app.delete('/categories/:id', async (req, reply) => {
    const id = parseId((req.params as { id: string }).id);
    getCategory(db(), id);
    const child = db()
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.parentId, id))
      .get();
    if (child) {
      throw conflict('Delete or move its sub-categories first', 'HAS_CHILDREN');
    }

    db().transaction((tx) => {
      // Affected transactions become uncategorised (and eligible for rules again).
      const affected = tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.categoryId, id))
        .all()
        .map((r) => r.id);
      tx.update(transactions)
        .set({ categoryId: null, categorySource: null, categoryRuleId: null })
        .where(eq(transactions.categoryId, id))
        .run();
      tx.delete(categories).where(eq(categories.id, id)).run(); // rules cascade
      if (affected.length > 0) recategorise(tx as unknown as Db, { ids: affected });
    });
    return reply.code(204).send();
  });

  /** Moves transactions, rules and sub-categories into the target, then deletes the source. */
  app.post('/categories/:id/merge', async (req) => {
    const id = parseId((req.params as { id: string }).id);
    const { targetId } = parse(mergeCategorySchema, req.body);
    if (id === targetId) throw badRequest('Cannot merge a category into itself');
    const source = getCategory(db(), id);
    const target = getCategory(db(), targetId);
    if (target.parentId === id) throw badRequest('Cannot merge a category into its own child');

    const children = db()
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.parentId, id))
      .all();
    if (children.length > 0 && target.parentId !== null) {
      throw badRequest('A category with sub-categories can only merge into a top-level category');
    }

    db().transaction((tx) => {
      tx.update(transactions)
        .set({ categoryId: targetId })
        .where(eq(transactions.categoryId, id))
        .run();
      tx.update(categoryRules)
        .set({ categoryId: targetId, updatedAt: now })
        .where(eq(categoryRules.categoryId, id))
        .run();
      if (children.length > 0) {
        tx.update(categories)
          .set({ parentId: targetId, type: target.type })
          .where(
            inArray(
              categories.id,
              children.map((c) => c.id),
            ),
          )
          .run();
      }
      tx.delete(categories).where(eq(categories.id, source.id)).run();
    });
    return listCategories(db()).find((c) => c.id === targetId);
  });
};
