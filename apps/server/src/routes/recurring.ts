import type { FastifyPluginAsync } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  applyRulesRequestSchema,
  recurringInputSchema,
  recurringUpdateSchema,
  type TransferDetectResult,
} from '@finance/shared';
import type { Db } from '../db/client';
import { accounts, categories, recurringEvents } from '../db/schema';
import { badRequest, notFound, parse, parseId } from '../lib/http';
import { dismissSuggestion, suggestRecurring } from '../recurring/detect';
import { addDays } from '../recurring/schedule';
import { listRecurring, todayNz, upcoming } from '../recurring/service';
import { detectTransfers } from '../transfers/detect';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

function assertRefs(db: Db, body: { categoryId?: number | null; accountId?: number | null }) {
  if (
    body.categoryId != null &&
    !db.select().from(categories).where(eq(categories.id, body.categoryId)).get()
  ) {
    throw badRequest('Category does not exist', 'UNKNOWN_CATEGORY');
  }
  if (
    body.accountId != null &&
    !db.select().from(accounts).where(eq(accounts.id, body.accountId)).get()
  ) {
    throw badRequest('Account does not exist', 'UNKNOWN_ACCOUNT');
  }
}

export const recurringRoutes: FastifyPluginAsync = async (app) => {
  const db = () => app.dbHandle.db;
  const byId = (id: number) => {
    const r = listRecurring(db()).find((x) => x.id === id);
    if (!r) throw notFound('Recurring item');
    return r;
  };

  app.get('/recurring', async () => listRecurring(db()));

  app.post('/recurring', async (req, reply) => {
    const body = parse(recurringInputSchema, req.body);
    assertRefs(db(), body);
    const row = db()
      .insert(recurringEvents)
      .values({
        ...body,
        endDate: body.endDate ?? null,
        categoryId: body.categoryId ?? null,
        accountId: body.accountId ?? null,
        matchKey: body.matchKey ?? null,
      })
      .returning({ id: recurringEvents.id })
      .get();
    return reply.code(201).send(byId(row.id));
  });

  app.patch('/recurring/:id', async (req) => {
    const id = parseId((req.params as { id: string }).id);
    const body = parse(recurringUpdateSchema, req.body);
    assertRefs(db(), body);
    const res = db()
      .update(recurringEvents)
      .set({ ...body, updatedAt: now })
      .where(eq(recurringEvents.id, id))
      .run();
    if (res.changes === 0) throw notFound('Recurring item');
    return byId(id);
  });

  app.delete('/recurring/:id', async (req, reply) => {
    const id = parseId((req.params as { id: string }).id);
    if (db().delete(recurringEvents).where(eq(recurringEvents.id, id)).run().changes === 0) {
      throw notFound('Recurring item');
    }
    return reply.code(204).send();
  });

  app.get('/recurring/suggestions', async () => suggestRecurring(db(), todayNz()));

  app.post('/recurring/suggestions/dismiss', async (req) => {
    const { matchKey } = parse(z.object({ matchKey: z.string().min(1).max(120) }), req.body);
    dismissSuggestion(db(), matchKey);
    return { ok: true };
  });

  app.get('/recurring/upcoming', async (req) => {
    const { days } = parse(
      z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }),
      req.query,
    );
    const today = todayNz();
    return upcoming(db(), today, addDays(today, days));
  });

  /** Pair money moved between your own accounts. dryRun (default) previews. */
  app.post('/transfers/detect', async (req): Promise<TransferDetectResult> => {
    const { dryRun } = parse(applyRulesRequestSchema, req.body);
    return dryRun
      ? detectTransfers(db(), { dryRun: true })
      : db().transaction((tx) => detectTransfers(tx as unknown as Db, { dryRun: false }));
  });
};
