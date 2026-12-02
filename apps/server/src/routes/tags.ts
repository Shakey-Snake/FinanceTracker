import type { FastifyPluginAsync } from 'fastify';
import { and, asc, count, eq, ne, sql } from 'drizzle-orm';
import { createTagSchema, updateTagSchema, type Tag } from '@finance/shared';
import type { Db } from '../db/client';
import { tags, transactionTags } from '../db/schema';
import { conflict, notFound, parse, parseId } from '../lib/http';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export function listTags(db: Db): Tag[] {
  return db
    .select({
      id: tags.id,
      name: tags.name,
      colour: tags.colour,
      transactionCount: count(transactionTags.transactionId),
    })
    .from(tags)
    .leftJoin(transactionTags, eq(transactionTags.tagId, tags.id))
    .groupBy(tags.id)
    .orderBy(asc(sql`${tags.name} COLLATE NOCASE`))
    .all();
}

function assertUniqueName(db: Db, name: string, selfId?: number) {
  const clash = db
    .select({ id: tags.id })
    .from(tags)
    .where(
      and(
        sql`${tags.name} = ${name} COLLATE NOCASE`,
        selfId !== undefined ? ne(tags.id, selfId) : undefined,
      ),
    )
    .get();
  if (clash) throw conflict(`A tag called "${name}" already exists`, 'DUPLICATE_NAME');
}

export const tagRoutes: FastifyPluginAsync = async (app) => {
  const db = () => app.dbHandle.db;

  app.get('/tags', async () => listTags(db()));

  app.post('/tags', async (req, reply) => {
    const body = parse(createTagSchema, req.body);
    assertUniqueName(db(), body.name);
    const row = db()
      .insert(tags)
      .values({ name: body.name, colour: body.colour })
      .returning({ id: tags.id })
      .get();
    return reply.code(201).send(listTags(db()).find((t) => t.id === row.id));
  });

  app.patch('/tags/:id', async (req) => {
    const id = parseId((req.params as { id: string }).id);
    const body = parse(updateTagSchema, req.body);
    if (!db().select({ id: tags.id }).from(tags).where(eq(tags.id, id)).get()) {
      throw notFound('Tag');
    }
    if (body.name !== undefined) assertUniqueName(db(), body.name, id);
    db()
      .update(tags)
      .set({ ...body, updatedAt: now })
      .where(eq(tags.id, id))
      .run();
    return listTags(db()).find((t) => t.id === id);
  });

  /** Removes the tag from every transaction (via cascade) and deletes it. */
  app.delete('/tags/:id', async (req, reply) => {
    const id = parseId((req.params as { id: string }).id);
    const res = db().delete(tags).where(eq(tags.id, id)).run();
    if (res.changes === 0) throw notFound('Tag');
    return reply.code(204).send();
  });
};
